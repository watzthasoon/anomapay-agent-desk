# Agent Spend Desk — private agent payments on AnomaPay

**What:** AI agents increasingly pay for APIs, data and services (x402-style),
but every payment is public and unbounded — one compromised agent can drain a
wallet and leak a company's whole spend graph. Agent Spend Desk puts a policy
control layer in front of AnomaPay's shielded payments: the agent *proposes*,
policy *decides*, a human *approves* the big ones, and the public sees nothing.

**Live demo:** https://watzthasoon.github.io/anomapay-agent-desk/?demo=1
(auto-walkthrough; drop `?demo=1` for the manual desk)

![Agent Spend Desk demo](docs/screenshot-demo.png)

**Who:** teams running autonomous agents that spend money; finance/compliance
owners who need caps and an approval trail; auditors who need proof of a
payment without public exposure.

## How it works

1. **Agent identity** (`src/anoma.ts`) — real `@anomaorg/anoma-app-sdk`
   (2.0.1, Apache-2.0) keyring + Pay Address generation/validation/decoding
   in-browser via the Rust ARM WASM bindings. Private keys stay in memory:
   never persisted, never logged.
2. **Payment intent** — the agent submits recipient Pay Address, amount
   (integer cents — no float money bugs), token, purpose and a single-use nonce.
3. **Policy engine** (`src/policy.ts`, pure + tested) — per-transaction cap,
   daily cap, recipient allow/denylist, token allowlist, velocity limit,
   replay/double-spend guards (intent id *and* nonce, burned exactly once),
   human-approval threshold. Every decision carries machine-readable reasons
   (`per_tx_cap_exceeded`, `nonce_replay`, …). Policy is editable live in the
   UI and persisted to `localStorage` for the demo — config only, never keys.
4. **Approval queue** (`src/desk.ts`) — intents above the threshold wait for a
   human approve/reject. Queued amounts reserve daily-cap headroom; rejection
   frees the reservation but the nonce stays burned, so a rejected payment can
   never be replayed under a new id. Double decisions are safe no-ops.
5. **Selective-disclosure receipt** (`src/receipt.ts`) — a SHA-256 commitment
   (fields + random salt) hides amount/recipient publicly. The owner reveals
   fields + salt to an auditor, who re-derives the hash in the audit view.
   Tampering with any field, or using the wrong salt, fails verification —
   try the built-in tamper button.
6. **Red-team lab** — replay, nonce-replay, over-cap, denylisted-recipient,
   invalid-address and velocity-burst attacks run live against an isolated
   copy of the same policy engine, so attacks never pollute the desk ledger.
7. **Audit log** — every policy verdict, queue decision and policy edit is
   recorded with actor, action and detail.

## Architecture

```
index.html          dashboard UI (dark theme, no framework)
src/main.ts         UI wiring: identity, propose, queue, policy, audit, red-team
src/desk.ts         orchestrator: approval queue + audit log (pure, tested)
src/policy.ts       policy engine + config sanitisation (pure, tested)
src/receipt.ts      selective-disclosure commitments (SHA-256)
src/anoma.ts        AnomaPay SDK wrapper (keyring / Pay Address, WASM)
src/*.test.ts       vitest: policy, desk/approval flow, disclosure, real SDK
```

The control layer (policy + desk + receipts) is deliberately dependency-free
TypeScript: it can wrap any agent framework and any shielded-payment rail.
AnomaPay provides the privacy layer — shielded Pay Addresses today, shielded
settlement once backend credentials land (see Honest status).

## Run it

```bash
npm install   # Node >= 22
npm test      # 22 tests: policy edges, approval flow, disclosure, real SDK WASM
npm run dev   # local app (Vite)
npm run build # tsc --noEmit + static bundle incl. WASM asset
npm run preview
```

**60-second demo script:** Generate agent keyring → Generate recipient
address → Submit $5 intent (approved, receipt minted) → Try a $25 intent
(queued) → Approve it in the queue (receipt minted) → Load receipt into the
auditor verifier → Verify ✓ → Tamper +$0.01 → Verify ✗ → Run red-team lab →
check the audit log. Then edit policy (e.g. lower the approval threshold to
$1) and watch verdicts change live.

## Judging-criteria mapping (AnomaPay track)

- **Technical implementation & SDK integration (40%)** — real AnomaPay SDK
  keyring/Pay Address encode-validate-decode in-browser (WASM), tested
  against the actual package, not mocks; typed, modular, dependency-light
  control layer; 22 passing tests; production build green. Settlement
  integration point is isolated in `src/anoma.ts` ready for Heliax backend
  credentials.
- **Privacy & security (25%)** — shielded Pay Addresses; amounts/recipients
  hidden behind salted commitments with selective disclosure; spend caps,
  allow/denylists, velocity limits, replay/double-spend guards, human
  approval for large payments; keys in-memory only; red-team lab proves the
  guards live; honest `pending_backend_credentials` labelling, no fake hashes.
- **Product & UX (20%)** — one-screen desk: identity, propose, approval
  queue with decision history, live policy editor, receipts + auditor
  verifier with tamper demo, red-team lab, audit log, at-a-glance stats.
- **Impact & adoption (15%)** — agent payments are arriving (x402/MPP) with
  no spend controls and no privacy; this is the missing control desk, and it
  doubles as the compliance/reporting tool the track brief asks for:
  private by default, provable to an auditor on demand.

## Honest status

Identity, policy, approvals, receipts and audit are **real and local today**.
Shielded settlement (mint/transfer/burn) requires the Anoma Pay backend,
indexer and Envio credentials from Heliax, plus a funded wallet — **pending**
(brief: "Builders receive credentials to connect their application to the
hosted backend"; request process not yet published). Until then the app
labels settlement `pending_backend_credentials` and never fabricates a
transaction hash. Demo persistence is `localStorage` for policy config only.

Built with LLM assistance, as welcomed by the AnomaPay track of the BNB Chain
Privacy Hackathon: *"LLM-assisted development is welcome. We care about real
products, not who typed the code."*
