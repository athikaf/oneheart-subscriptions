import { useState, useCallback } from 'react'
import type { StepResult } from './oneheart'
import {
  BLOOD_BANK_KP, PARTNER_KP, DONOR_KP, ONEHEART_KP,
  airdropAll, setupMockUSDC, issueCredential,
  createFixedDelegation, claimReward,
  explorerUrl, shortAddr,
} from './oneheart'
import './App.css'

// ─── Types ────────────────────────────────────────────────────────────────────

type StepId = 'airdrop' | 'setup' | 'credential' | 'delegation' | 'claim'
type StepStatus = 'idle' | 'loading' | 'done' | 'error'

interface StepState {
  status: StepStatus
  result?: StepResult
  log: string[]
}

const INITIAL: Record<StepId, StepState> = {
  airdrop:    { status: 'idle', log: [] },
  setup:      { status: 'idle', log: [] },
  credential: { status: 'idle', log: [] },
  delegation: { status: 'idle', log: [] },
  claim:      { status: 'idle', log: [] },
}

// ─── App ──────────────────────────────────────────────────────────────────────

export default function App() {
  const [steps, setSteps] = useState(INITIAL)

  const update = (id: StepId, patch: Partial<StepState>) =>
    setSteps(s => ({ ...s, [id]: { ...s[id], ...patch } }))

  const appendLog = (id: StepId, msg: string) =>
    setSteps(s => ({ ...s, [id]: { ...s[id], log: [...s[id].log, msg] } }))

  const run = useCallback(async (id: StepId, fn: (cb: (m: string) => void) => Promise<StepResult>) => {
    update(id, { status: 'loading', log: [], result: undefined })
    const result = await fn((msg) => appendLog(id, msg))
    update(id, { status: result.success ? 'done' : 'error', result })
  }, [])

  const s = steps

  return (
    <div className="app">
      <header>
        <div className="header-inner">
          <div className="logo">
            <span className="logo-mark">♥</span>
            <span className="logo-text">OneHeart Protocol</span>
          </div>
          <div className="header-meta">
            <span className="badge">Solana Devnet</span>
            <span className="badge badge-program">De1eg...vR44</span>
          </div>
        </div>
        <p className="tagline">
          Blood donor loyalty powered by Solana Native Subscriptions &amp; Allowances
        </p>
      </header>

      <div className="wallets-bar">
        <WalletChip label="Canadian Blood Services" kp={BLOOD_BANK_KP} color="var(--red)" />
        <WalletChip label="Tim Hortons CSR" kp={PARTNER_KP} color="var(--brown)" />
        <WalletChip label="Donor" kp={DONOR_KP} color="var(--green)" />
        <WalletChip label="OneHeart" kp={ONEHEART_KP} color="var(--purple)" />
      </div>

      <main>
        <StepCard
          num="01"
          title="Airdrop SOL"
          subtitle="Fund all four demo wallets on devnet"
          state={s.airdrop}
          disabled={false}
          onRun={() => run('airdrop', airdropAll)}
          buttonLabel="Airdrop All"
        />

        <StepCard
          num="02"
          title="Create Mock USDC"
          subtitle="Mint test token, fund Tim Hortons CSR wallet with 100 USDG"
          state={s.setup}
          disabled={s.airdrop.status !== 'done'}
          onRun={() => run('setup', setupMockUSDC)}
          buttonLabel="Setup Token"
        />

        <StepCard
          num="03"
          title="Blood Bank Issues Credential"
          subtitle="Canadian Blood Services signs donation event onchain — zero financial role"
          state={s.credential}
          disabled={s.setup.status !== 'done'}
          onRun={() => run('credential', issueCredential)}
          buttonLabel="Issue Credential"
          repeatable
          repeatLabel="Issue Again (next donation)"
        />

        <StepCard
          num="04"
          title="Partner Creates Fixed Delegation"
          subtitle="Tim Hortons commits 100 USDG CSR budget via Subscriptions & Allowances"
          state={s.delegation}
          disabled={s.setup.status !== 'done'}
          onRun={() => run('delegation', createFixedDelegation)}
          buttonLabel="Create Delegation"
        />

        <StepCard
          num="05"
          title="Donor Claims Reward"
          subtitle="OneHeart draws from delegation — 100% reaches the donor"
          state={s.claim}
          disabled={s.delegation.status !== 'done' || s.credential.status !== 'done'}
          onRun={() => run('claim', claimReward)}
          buttonLabel="Claim Reward"
          repeatable
          repeatLabel="Claim Again"
        />
      </main>

      <footer>
        <p>
          Built by <strong>Athika Fatima</strong> — Blockchain North · Superteam Canada · Toronto
        </p>
        <p className="footer-sub">
          Subscriptions Program: <code>De1egAFMkMWZSN5rYXRj9CAdheBamobVNubTsi9avR44</code>
        </p>
      </footer>
    </div>
  )
}

// ─── WalletChip ───────────────────────────────────────────────────────────────

function WalletChip({ label, kp, color }: { label: string; kp: { publicKey: { toBase58: () => string } }; color: string }) {
  return (
    <div className="wallet-chip">
      <span className="chip-dot" style={{ background: color }} />
      <div>
        <div className="chip-label">{label}</div>
        <div className="chip-addr">{shortAddr(kp.publicKey.toBase58())}</div>
      </div>
    </div>
  )
}

// ─── StepCard ─────────────────────────────────────────────────────────────────

interface StepCardProps {
  num: string
  title: string
  subtitle: string
  state: StepState
  disabled: boolean
  onRun: () => void
  buttonLabel: string
  repeatable?: boolean
  repeatLabel?: string
}

function StepCard({ num, title, subtitle, state, disabled, onRun, buttonLabel, repeatable, repeatLabel }: StepCardProps) {
  const isDone = state.status === 'done'
  const isLoading = state.status === 'loading'
  const isError = state.status === 'error'

  return (
    <div className={`step-card ${isDone ? 'done' : ''} ${isError ? 'error' : ''} ${disabled ? 'disabled' : ''}`}>
      <div className="step-header">
        <span className="step-num">{num}</span>
        <div className="step-titles">
          <h2>{title}</h2>
          <p>{subtitle}</p>
        </div>
        <div className="step-status">
          {isDone && <span className="status-icon">✓</span>}
          {isError && <span className="status-icon err">✗</span>}
        </div>
      </div>

      {/* Log */}
      {state.log.length > 0 && (
        <div className="step-log">
          {state.log.map((l, i) => <div key={i} className="log-line">→ {l}</div>)}
        </div>
      )}

      {/* Result */}
      {state.result && (
        <div className={`step-result ${state.result.success ? '' : 'result-error'}`}>
          <div className="result-message">{state.result.message}</div>
          {state.result.data && (
            <div className="result-data">
              {Object.entries(state.result.data).map(([k, v]) => (
                <div key={k} className="result-row">
                  <span className="result-key">{k}</span>
                  <span className="result-val">{v}</span>
                </div>
              ))}
            </div>
          )}
          {state.result.signature && (
            <a
              className="solscan-link"
              href={explorerUrl(state.result.signature)}
              target="_blank"
              rel="noopener noreferrer"
            >
              View on Solscan ↗
            </a>
          )}
        </div>
      )}

      {/* Button */}
      <div className="step-actions">
        <button
          className="step-btn"
          disabled={disabled || isLoading}
          onClick={onRun}
        >
          {isLoading ? <span className="spinner" /> : null}
          {isLoading ? 'Working...' : (isDone && repeatable ? repeatLabel : buttonLabel)}
        </button>
      </div>
    </div>
  )
}
