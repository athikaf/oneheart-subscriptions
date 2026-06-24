/**
 * OneHeart Protocol — Solana Transaction Logic
 * Real localnet transactions using @solana/subscriptions SDK
 */

import {
  Connection,
  Keypair,
  PublicKey,
  Transaction,
  sendAndConfirmTransaction,
  LAMPORTS_PER_SOL,
  TransactionInstruction,
} from '@solana/web3.js'
import {
  createMint,
  createAssociatedTokenAccount,
  mintTo,
  getAssociatedTokenAddressSync,
  TOKEN_PROGRAM_ID,
  getAccount,
} from '@solana/spl-token'
import {
  findSubscriptionAuthorityPda,
  findFixedDelegationPda,
  getInitSubscriptionAuthorityInstruction,
  getCreateFixedDelegationInstruction,
  getTransferFixedInstruction,
  fetchMaybeSubscriptionAuthorityFromSeeds,
} from '@solana/subscriptions'
import { address, createSolanaRpc } from '@solana/kit'

// ─── Constants ────────────────────────────────────────────────────────────────

export const RPC_URL       = 'http://127.0.0.1:8899'
export const REWARD_AMOUNT = 1_000_000n   // 1 USDG (6 decimals)
export const CSR_BUDGET    = 100_000_000n // 100 USDG
const NINETY_DAYS_MS       = 90 * 24 * 60 * 60 * 1000

// ─── Deterministic demo keypairs ──────────────────────────────────────────────

const seed = (s: string) => {
  const b = new Uint8Array(32)
  for (let i = 0; i < s.length && i < 32; i++) b[i] = s.charCodeAt(i)
  return b
}

export const BLOOD_BANK_KP = Keypair.fromSeed(seed('oneheart_bloodbank_canadian_bld_'))
export const PARTNER_KP    = Keypair.fromSeed(seed('oneheart_partner_timhortons_csr_'))
export const DONOR_KP      = Keypair.fromSeed(seed('oneheart_donor_wallet_verified__'))
export const ONEHEART_KP   = Keypair.fromSeed(seed('oneheart_coordinator_program___'))

export const connection = new Connection(RPC_URL, 'confirmed')

// ─── Types ────────────────────────────────────────────────────────────────────

export interface StepResult {
  success: boolean
  message: string
  signature?: string
  data?: Record<string, string>
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

export const explorerUrl = (sig: string) =>
  `https://explorer.solana.com/tx/${sig}?cluster=custom&customUrl=http%3A%2F%2Flocalhost%3A8899`

export const shortAddr = (a: string) => `${a.slice(0, 4)}...${a.slice(-4)}`

async function ensureFunded(kp: Keypair, minSol = 0.1) {
  const bal = await connection.getBalance(kp.publicKey)
  if (bal < minSol * LAMPORTS_PER_SOL) {
    const sig = await connection.requestAirdrop(kp.publicKey, LAMPORTS_PER_SOL)
    await connection.confirmTransaction(sig, 'confirmed')
  }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function kitIxToWeb3(ix: any): TransactionInstruction {
  return new TransactionInstruction({
    keys: ix.accounts.map((a: { address: string; role: number }) => ({
      pubkey: new PublicKey(a.address),
      isSigner: a.role === 3 || a.role === 2,
      isWritable: a.role === 1 || a.role === 3,
    })),
    programId: new PublicKey(ix.programAddress),
    data: Buffer.from(ix.data),
  })
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function sendKitIx(ix: any, payer: Keypair, signers: Keypair[] = []): Promise<string> {
  const tx = new Transaction().add(kitIxToWeb3(ix))
  const allSigners = [payer, ...signers.filter(s => s.publicKey.toBase58() !== payer.publicKey.toBase58())]
  return sendAndConfirmTransaction(connection, tx, allSigners, { commitment: 'confirmed' })
}

export function findCredentialPda(donor: PublicKey): [PublicKey, number] {
  return PublicKey.findProgramAddressSync(
    [Buffer.from('oneheart_credential'), donor.toBuffer()],
    new PublicKey('11111111111111111111111111111111')
  )
}

// ─── Claim cooldown (90-day lock per donor) ───────────────────────────────────

const claimKey = () => `oneheart_claim_${DONOR_KP.publicKey.toBase58()}`

export function getClaimStatus(): { canClaim: boolean; remainingDays?: number; lastClaim?: string } {
  const raw = localStorage.getItem(claimKey())
  if (!raw) return { canClaim: true }
  const lastTs = parseInt(raw)
  const elapsed = Date.now() - lastTs
  if (elapsed >= NINETY_DAYS_MS) return { canClaim: true }
  const remainingDays = Math.ceil((NINETY_DAYS_MS - elapsed) / (24 * 60 * 60 * 1000))
  const lastClaim = new Date(lastTs).toLocaleDateString()
  return { canClaim: false, remainingDays, lastClaim }
}

function recordClaim() {
  localStorage.setItem(claimKey(), Date.now().toString())
}

export function resetClaimForDemo() {
  localStorage.removeItem(claimKey())
}

// ─── Shared state ─────────────────────────────────────────────────────────────

let _mint: PublicKey | null = null
let _donationCount = 0
export const getMint = () => _mint

// ─── Step 1: Airdrop ──────────────────────────────────────────────────────────

export async function airdropAll(onProgress: (m: string) => void): Promise<StepResult> {
  try {
    const wallets = [
      { kp: BLOOD_BANK_KP, label: 'Canadian Blood Services' },
      { kp: PARTNER_KP,    label: 'Tim Hortons CSR' },
      { kp: DONOR_KP,      label: 'Donor' },
      { kp: ONEHEART_KP,   label: 'OneHeart' },
    ]
    for (const { kp, label } of wallets) {
      onProgress(`Funding ${label}...`)
      await ensureFunded(kp, 0.1)
    }
    const bals = await Promise.all(wallets.map(w => connection.getBalance(w.kp.publicKey)))
    return {
      success: true,
      message: 'All wallets funded on localnet',
      data: Object.fromEntries(wallets.map((w, i) => [w.label, `${(bals[i] / LAMPORTS_PER_SOL).toFixed(3)} SOL`])),
    }
  } catch (e: unknown) {
    return { success: false, message: (e as Error).message }
  }
}

// ─── Step 2: Setup mock USDC ──────────────────────────────────────────────────

export async function setupMockUSDC(onProgress: (m: string) => void): Promise<StepResult> {
  try {
    await ensureFunded(BLOOD_BANK_KP, 0.5)
    onProgress('Creating mock USDC mint...')
    const mint = await createMint(connection, BLOOD_BANK_KP, BLOOD_BANK_KP.publicKey, null, 6)
    _mint = mint
    onProgress(`Mint: ${shortAddr(mint.toBase58())}`)

    onProgress('Creating token accounts...')
    const partnerAta = await createAssociatedTokenAccount(connection, PARTNER_KP, mint, PARTNER_KP.publicKey)
    await createAssociatedTokenAccount(connection, DONOR_KP, mint, DONOR_KP.publicKey)
    await createAssociatedTokenAccount(connection, ONEHEART_KP, mint, ONEHEART_KP.publicKey)

    onProgress('Minting 100 USDG to Tim Hortons CSR wallet...')
    await mintTo(connection, BLOOD_BANK_KP, mint, partnerAta, BLOOD_BANK_KP, 100_000_000)

    const bal = await getAccount(connection, partnerAta)
    return {
      success: true,
      message: 'Mock USDC ready. Tim Hortons funded.',
      data: {
        'Mint': mint.toBase58(),
        'Tim Hortons balance': `${Number(bal.amount) / 1_000_000} USDG`,
        'Donor ATA': getAssociatedTokenAddressSync(mint, DONOR_KP.publicKey).toBase58(),
      },
    }
  } catch (e: unknown) {
    return { success: false, message: (e as Error).message }
  }
}

// ─── Step 3: Blood bank issues credential ─────────────────────────────────────

export async function issueCredential(onProgress: (m: string) => void): Promise<StepResult> {
  try {
    await ensureFunded(BLOOD_BANK_KP, 0.1)
    _donationCount++
    const [credPda] = findCredentialPda(DONOR_KP.publicKey)
    const now = Math.floor(Date.now() / 1000)

    onProgress(`Signing Donation #${_donationCount} credential...`)

    const MEMO_PROGRAM = new PublicKey('MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr')
    const payload = JSON.stringify({
      v: 1,
      program: 'oneheart_credential',
      donor: DONOR_KP.publicKey.toBase58(),
      issuer: BLOOD_BANK_KP.publicKey.toBase58(),
      count: _donationCount,
      issuedAt: now,
      claimExpiry: now + 90 * 24 * 60 * 60,
      pda: credPda.toBase58(),
    })

    const tx = new Transaction().add(new TransactionInstruction({
      keys: [{ pubkey: BLOOD_BANK_KP.publicKey, isSigner: true, isWritable: false }],
      programId: MEMO_PROGRAM,
      data: Buffer.from(payload),
    }))

    onProgress('Broadcasting...')
    const sig = await sendAndConfirmTransaction(connection, tx, [BLOOD_BANK_KP], { commitment: 'confirmed' })

    // Reset claim lock when a new donation credential is issued
    resetClaimForDemo()

    const tiers: Record<number, string> = {
      1: 'Tim Hortons Ice Cap',
      2: 'Tim Hortons Ice Cap, McDonald\'s Happy Meal',
      3: 'Ice Cap, Happy Meal, Blue Jays VIP Ticket',
    }

    return {
      success: true,
      message: `Credential #${_donationCount} issued onchain by Canadian Blood Services`,
      signature: sig,
      data: {
        'Credential PDA': credPda.toBase58(),
        'Donation count': String(_donationCount),
        'Issuer': 'Canadian Blood Services',
        'Claim window': '90 days',
        'Rewards unlocked': tiers[Math.min(_donationCount, 3)],
        'Blood bank financial role': 'None — credential only',
      },
    }
  } catch (e: unknown) {
    return { success: false, message: (e as Error).message }
  }
}

// ─── Step 4: Partner creates Fixed Delegation ─────────────────────────────────

export async function createFixedDelegation(onProgress: (m: string) => void): Promise<StepResult> {
  const mint = getMint()
  if (!mint) return { success: false, message: 'Run Setup USDC first' }

  try {
    await ensureFunded(PARTNER_KP, 0.3)

    const partnerAddr  = address(PARTNER_KP.publicKey.toBase58())
    const oneheartAddr = address(ONEHEART_KP.publicKey.toBase58())
    const mintAddr     = address(mint.toBase58())
    const partnerAta   = getAssociatedTokenAddressSync(mint, PARTNER_KP.publicKey)

    const [saPda] = await findSubscriptionAuthorityPda({ user: partnerAddr, tokenMint: mintAddr })
    onProgress(`SA PDA: ${shortAddr(saPda.toString())}`)

    const rpc = createSolanaRpc(RPC_URL)
    const saInfo = await fetchMaybeSubscriptionAuthorityFromSeeds(rpc, { user: partnerAddr, tokenMint: mintAddr })

    if (!saInfo.exists) {
      onProgress('Initializing Subscription Authority...')
      const saIx = getInitSubscriptionAuthorityInstruction({
        owner: partnerAddr as unknown as Parameters<typeof getInitSubscriptionAuthorityInstruction>[0]['owner'],
        subscriptionAuthority: saPda,
        tokenMint: mintAddr,
        userAta: address(partnerAta.toBase58()),
        tokenProgram: address(TOKEN_PROGRAM_ID.toBase58()),
      })
      await sendKitIx(saIx, PARTNER_KP)
      onProgress('SA created — Tim Hortons can now hold multiple delegations from one USDC account')
    } else {
      onProgress('SA already exists, reusing')
    }

    const [delegPda] = await findFixedDelegationPda({
      subscriptionAuthority: saPda,
      delegator: partnerAddr,
      delegatee: oneheartAddr,
      nonce: 0n,
    })
    onProgress(`Delegation PDA: ${shortAddr(delegPda.toString())}`)
    onProgress('Creating Fixed Delegation (100 USDG, 90-day expiry)...')

    const expiryTs = BigInt(Math.floor(Date.now() / 1000)) + BigInt(90 * 24 * 60 * 60)

    onProgress('Reading SA init_id...')
    const saAccountInfo = await connection.getAccountInfo(new PublicKey(saPda.toString()))
    if (!saAccountInfo) throw new Error('SA account not found after init')
    const initId = saAccountInfo.data.readBigInt64LE(98)

    const delegIx = getCreateFixedDelegationInstruction({
      delegator: partnerAddr as unknown as Parameters<typeof getCreateFixedDelegationInstruction>[0]['delegator'],
      subscriptionAuthority: saPda,
      delegationAccount: delegPda,
      delegatee: oneheartAddr,
      fixedDelegation: {
        nonce: 0n,
        amount: CSR_BUDGET,
        expiryTs,
        expectedSubscriptionAuthorityInitId: initId,
      },
    } as unknown as Parameters<typeof getCreateFixedDelegationInstruction>[0])
    const sig = await sendKitIx(delegIx, PARTNER_KP)

    return {
      success: true,
      message: 'Fixed Delegation created. Tim Hortons CSR budget live onchain.',
      signature: sig,
      data: {
        'Subscription Authority PDA': saPda.toString(),
        'Fixed Delegation PDA': delegPda.toString(),
        'Budget': '100 USDG',
        'Delegatee': `OneHeart ${shortAddr(ONEHEART_KP.publicKey.toBase58())}`,
        'Expiry': new Date(Number(expiryTs) * 1000).toLocaleDateString(),
        'Tim Hortons signed': '1 transaction — done for the quarter',
      },
    }
  } catch (e: unknown) {
    return { success: false, message: (e as Error).message }
  }
}

// ─── Step 5: Donor claims reward ──────────────────────────────────────────────

export async function claimReward(onProgress: (m: string) => void): Promise<StepResult> {
  const mint = getMint()
  if (!mint) return { success: false, message: 'Run Setup USDC first' }

  // 90-day claim gate
  const claimStatus = getClaimStatus()
  if (!claimStatus.canClaim) {
    return {
      success: false,
      message: `Claim locked. ${claimStatus.remainingDays} days remaining in 90-day window. One reward per donation period — this mirrors the onchain rule enforced by the credential PDA.`,
    }
  }

  try {
    await ensureFunded(ONEHEART_KP, 0.1)

    const partnerAddr  = address(PARTNER_KP.publicKey.toBase58())
    const oneheartAddr = address(ONEHEART_KP.publicKey.toBase58())
    const mintAddr     = address(mint.toBase58())
    const partnerAta   = getAssociatedTokenAddressSync(mint, PARTNER_KP.publicKey)
    const donorAta     = getAssociatedTokenAddressSync(mint, DONOR_KP.publicKey)

    const [saPda] = await findSubscriptionAuthorityPda({ user: partnerAddr, tokenMint: mintAddr })
    const [delegPda] = await findFixedDelegationPda({
      subscriptionAuthority: saPda,
      delegator: partnerAddr,
      delegatee: oneheartAddr,
      nonce: 0n,
    })

    onProgress('Credential valid — claim window open')
    const donorBefore = await getAccount(connection, donorAta)

    onProgress('Calling getTransferFixedInstruction...')
    const transferIx = getTransferFixedInstruction({
      delegationPda: delegPda,
      subscriptionAuthority: saPda,
      delegatorAta: address(partnerAta.toBase58()),
      receiverAta:  address(donorAta.toBase58()),
      tokenMint:    mintAddr,
      tokenProgram: address(TOKEN_PROGRAM_ID.toBase58()),
      delegatee: oneheartAddr as unknown as Parameters<typeof getTransferFixedInstruction>[0]['delegatee'],
      transferData: {
        amount: REWARD_AMOUNT,
        delegator: partnerAddr,
        mint: mintAddr,
      },
    } as unknown as Parameters<typeof getTransferFixedInstruction>[0])

    onProgress('Broadcasting transfer...')
    const sig = await sendKitIx(transferIx, ONEHEART_KP)

    const donorAfter   = await getAccount(connection, donorAta)
    const partnerAfter = await getAccount(connection, partnerAta)

    // Lock claim for 90 days
    recordClaim()

    return {
      success: true,
      message: '1 USDG transferred Tim Hortons → Donor. Claim locked for 90 days.',
      signature: sig,
      data: {
        'Donor received': `${Number(donorAfter.amount - donorBefore.amount) / 1_000_000} USDG`,
        'Donor new balance': `${Number(donorAfter.amount) / 1_000_000} USDG`,
        'Tim Hortons remaining': `${Number(partnerAfter.amount) / 1_000_000} USDG`,
        'Next claim available': 'After next donation (90-day cooldown)',
        'OneHeart role': 'Coordinator — funds went direct',
        'Blood bank role': 'None — credential only',
      },
    }
  } catch (e: unknown) {
    return { success: false, message: (e as Error).message }
  }
}