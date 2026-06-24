# OneHeart Protocol x Solana Native Subscriptions & Allowances

> A blood donor loyalty system built on Solana's new Fixed Delegation primitive. Corporate partners commit CSR budgets onchain. Verified donors claim tiered rewards. Compliant by construction.

**Superteam Canada Bounty Submission**
Built by [Athika Fatima](https://linkedin.com/in/athika-fatima)

---

## Why This Exists

My father has donated blood for over 25 years. He has never received anything in return. Millions of Canadians who could donate, don't — not because they don't care, but because there is no infrastructure to recognize them at scale.

OneHeart Protocol coordinates blood donation incentives on Solana. Corporate partners direct their CSR budgets toward verified donors through trustless, onchain reward distribution. The blood bank has zero financial role. The reward is retroactive. Compliant with Canadian Blood Services policy and Health Canada guidelines by design.

---

## Live Demo

A React web app with five sequential steps, each firing real transactions against a local Solana validator running the Subscriptions program at its canonical address `De1egAFMkMWZSN5rYXRj9CAdheBamobVNubTsi9avR44`.

---

## The Three-Party Model

```
Canadian Blood Services  →  signs credential onchain after verified donation
                                        ↓
                             OneHeart reads credential, verifies claim window is open
                                        ↓
Tim Hortons              →  pre-authorized CSR budget via Fixed Delegation
                                        ↓
                             OneHeart calls getTransferFixedInstruction
                                        ↓
Donor                    →  receives full reward — 100% of committed amount
```

The blood bank signs nothing financial. Tim Hortons commits budget in one transaction and is done. OneHeart coordinates without ever holding funds.

---

## Reward Tiers

Cumulative — donors choose one per donation event. 90-day claim window per donation.

| Donation | New option unlocked | Full menu available |
|---|---|---|
| 1 | Tim Hortons Ice Cap | Ice Cap |
| 2 | McDonald's Happy Meal | Ice Cap, Happy Meal |
| 3 | Blue Jays VIP Ticket | Ice Cap, Happy Meal, Blue Jays |

---

## How the Subscriptions SDK Is Used

### Why we include the subscriptions folder

The `subscriptions/` directory contains the cloned [solana-program/subscriptions](https://github.com/solana-program/subscriptions) repo. We use it solely to obtain the compiled program binary via:

```bash
solana program dump De1egAFMkMWZSN5rYXRj9CAdheBamobVNubTsi9avR44 subscriptions.so --url devnet
```

This lets us run the canonical Subscriptions program at its exact mainnet/devnet address on a local validator — no Rust compilation needed, no devnet rate limits, full control over the environment. The program binary is loaded at startup via `--bpf-program` so every transaction in the demo hits the real audited program logic, just locally.

### Fixed Delegation — the core primitive

The entire reward flow runs through two SDK calls.

**Step 1: Init Subscription Authority**

```typescript
import {
  findSubscriptionAuthorityPda,
  getInitSubscriptionAuthorityInstruction,
} from '@solana/subscriptions'

const [saPda] = await findSubscriptionAuthorityPda({
  user:      partnerAddress,
  tokenMint: usdcMint,
})

const saIx = getInitSubscriptionAuthorityInstruction({
  owner:                 partnerSigner,
  subscriptionAuthority: saPda,
  tokenMint:             usdcMint,
  userAta:               partnerUsdcAta,
  tokenProgram:          TOKEN_PROGRAM_ADDRESS,
})
```

The SA PDA becomes the single SPL delegate on Tim Hortons' USDC account with `u64::MAX` approval. This solves SPL Token's one-delegate limit — Tim Hortons can now hold their OneHeart delegation, a payroll Recurring Delegation, and a Helius API Subscription Plan all from the same USDC account simultaneously. Each arrangement lives in its own sub-PDA gated by the SA.

**Step 2: Create Fixed Delegation**

```typescript
import {
  findFixedDelegationPda,
  getCreateFixedDelegationInstruction,
} from '@solana/subscriptions'

const [delegPda] = await findFixedDelegationPda({
  subscriptionAuthority: saPda,
  delegator:             partnerAddress,
  delegatee:             oneheartAddress,
  nonce:                 0n,
})

// Read SA's init_id from account data
// Layout: discriminator(1) + owner(32) + mint(32) + payer(32) + bump(1) + init_id(i64=8)
const saAccount = await connection.getAccountInfo(new PublicKey(saPda))
const initId    = saAccount.data.readBigInt64LE(98)

const delegIx = getCreateFixedDelegationInstruction({
  delegator:             partnerSigner,
  subscriptionAuthority: saPda,
  delegationAccount:     delegPda,
  delegatee:             oneheartAddress,
  fixedDelegation: {
    nonce:                               0n,
    amount:                              100_000_000n, // 100 USDG
    expiryTs:                            BigInt(now + 90 * 24 * 60 * 60),
    expectedSubscriptionAuthorityInitId: initId,
  },
})
```

The `expectedSubscriptionAuthorityInitId` field is a security binding. The program stores the SA's creation slot and requires callers to pass it back. If someone closes and recreates the SA to invalidate delegations, the init ID changes and this delegation fails. Security enforced at the protocol level.

Tim Hortons signs one transaction. Budget auto-depletes as claims come in. Unused balance returns at expiry.

**Step 3: Transfer (reward claim)**

```typescript
import { getTransferFixedInstruction } from '@solana/subscriptions'

const transferIx = getTransferFixedInstruction({
  delegationPda:         delegPda,
  subscriptionAuthority: saPda,
  delegatorAta:          partnerUsdcAta,   // funds come from here
  receiverAta:           donorUsdcAta,     // funds land here
  tokenMint:             usdcMint,
  tokenProgram:          TOKEN_PROGRAM_ADDRESS,
  delegatee:             oneheartSigner,   // OneHeart signs
  transferData: {
    amount:    1_000_000n,     // 1 USDG
    delegator: partnerAddress,
    mint:      usdcMint,
  },
})
```

The program enforces: cap not exceeded, delegation not expired, delegation not revoked. If any check fails the transaction fails onchain. OneHeart cannot draw more than Tim Hortons authorized. Funds move directly from Tim Hortons' ATA to the donor's ATA — OneHeart's wallet is never in the path.

---

## Credential Layer

The blood bank issues credentials via a signed Memo transaction. The credential encodes:

```json
{
  "program":     "oneheart_credential",
  "donor":       "<donor wallet>",
  "issuer":      "<Canadian Blood Services wallet>",
  "count":       1,
  "issuedAt":    1750000000,
  "claimExpiry": 1757776000,
  "pda":         "<credential PDA address>"
}
```

The credential PDA is derived deterministically:

```typescript
PublicKey.findProgramAddressSync(
  [Buffer.from('oneheart_credential'), donorWallet.toBuffer()],
  ONEHEART_CREDENTIAL_PROGRAM_ID
)
```

One PDA per donor, updated on each donation. In production this is a deployed Anchor program that the transfer instruction CPIs into before executing the draw — verifying `pendingClaim = true` and `currentTime < claimExpiry`. In this demo the credential is a signed memo and the claim gate is enforced client-side with a 90-day localStorage lock. The blood bank's signature is the authority — only Canadian Blood Services can issue credentials.

The 90-day cooldown between donations mirrors Canadian Blood Services' real donation policy and will be enforced onchain in the production credential program.

---

## Revenue Model

OneHeart charges brand partners a quarterly onboarding fee ($1,500–$2,000 CAD) invoiced off-platform. The CSR draw is a clean pass-through — 100% of committed budget reaches donors. The pitch: "Every dollar you commit reaches a donor. We charge you to run and report the program, not to skim your donation budget."

---

## Compliance

OneHeart's architecture enforces the ethical boundary technically:

- Reward is retroactive. The credential is issued after a verified donation. No promise of reward exists before donation.
- Blood bank has zero financial role. Canadian Blood Services signs no token transactions.
- 90-day cooldown mirrors CBS real policy.
- Expiring claims are not stored value under Canadian financial regulations.

---

## Setup

### Prerequisites
- Node.js 18+
- Solana CLI

### Start the local validator

```bash
# Download the program binary from devnet
solana program dump De1egAFMkMWZSN5rYXRj9CAdheBamobVNubTsi9avR44 subscriptions.so --url devnet

# Start validator with program loaded at canonical address
solana-test-validator --bpf-program De1egAFMkMWZSN5rYXRj9CAdheBamobVNubTsi9avR44 subscriptions.so --reset
```

### Fund demo wallets

```bash
solana airdrop 10 8KxuD4RgMTJHTEUMCsfDjtLsMFNn8rvHSd8Th2cHaRnG --url localhost
solana airdrop 10 Gq1dx8RxiKV3fhmUixJQ4UU6GzmeBhg8eQevwkxcbEtc --url localhost
solana airdrop 10 4Qd29CESe3LW9c7CQSvU8ZZgVwKDiBZNwX3k2HQhg8Kj --url localhost
solana airdrop 10 7xkBycegsnRhT5C5rjREdjMGzpa4qZZJzHMWjbr6bvmm --url localhost
```

### Run the app

```bash
npm install --legacy-peer-deps
npm run dev
```

Open `http://localhost:5173` and click the five steps in order.

---

## Demo Walkthrough

| Step | Who | What happens onchain |
|---|---|---|
| 01 Airdrop | All | Wallets funded via localnet airdrop |
| 02 Setup USDC | Blood Bank | Mock USDC mint created, 100 USDG minted to Tim Hortons |
| 03 Issue Credential | Canadian Blood Services | Signed memo tx — donation event recorded, tier unlocked |
| 04 Fixed Delegation | Tim Hortons | SA PDA initialized, Fixed Delegation created (100 USDG, 90 days) |
| 05 Claim Reward | OneHeart + Donor | `getTransferFixedInstruction` — 1 USDG Tim Hortons → Donor |

---

## Wallet Addresses (Demo Keypairs)

All keypairs are deterministically generated from seeds for reproducibility.

| Role | Address |
|---|---|
| Canadian Blood Services | `8KxuD4RgMTJHTEUMCsfDjtLsMFNn8rvHSd8Th2cHaRnG` |
| Tim Hortons CSR | `Gq1dx8RxiKV3fhmUixJQ4UU6GzmeBhg8eQevwkxcbEtc` |
| Donor | `4Qd29CESe3LW9c7CQSvU8ZZgVwKDiBZNwX3k2HQhg8Kj` |
| OneHeart | `7xkBycegsnRhT5C5rjREdjMGzpa4qZZJzHMWjbr6bvmm` |

---

## Canadian Context

Canadian Blood Services is a federally chartered nonprofit serving all provinces except Quebec. Approximately 1 million donations per year. Chronic shortages in O-negative and rare blood types. No existing technology to recognize donors at scale.

OneHeart's first blood camp pilot runs in the Greater Toronto Area. This submission is Superteam Canada's ecosystem building in the most direct sense possible — a Canadian builder, solving a Canadian health problem, using Solana infrastructure that shipped four weeks ago.

---

## Resources

- [Solana Subscriptions & Allowances](https://solana.com/news/subscriptions-and-allowances)
- [GitHub: solana-program/subscriptions](https://github.com/solana-program/subscriptions)
- [Solana Docs: Fixed Delegation](https://solana.com/docs/payments/subscriptions/fixed-delegation)
- [Chainstack Deep Dive](https://docs.chainstack.com/docs/solana-subscriptions-and-allowances)

---

**Athika Fatima** 