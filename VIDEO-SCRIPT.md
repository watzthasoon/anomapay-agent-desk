# Video pitch script (60-90s) — not recorded yet

[0:00-0:10] Hook, dashboard home on screen
"AI agents are starting to pay for APIs and services on their own. But every payment is public, and nothing stops a compromised agent from draining the wallet. Agent Spend Desk fixes both."

[0:10-0:25] Identity section, generate keyring
"The agent gets a real AnomaPay identity in the browser — keyring and shielded Pay Address from the official SDK, keys never leave memory. Open the demo link with ?demo=1 and it runs this whole flow itself."

[0:25-0:45] Propose intent, policy verdict, approval queue
"The agent proposes a payment intent. Policy decides: per-transaction and daily caps, allowlists, velocity limits, replay guards. Small payments pass. Big ones wait in a human approval queue — approve or reject, every decision audit-logged. A rejected payment's nonce stays burned, so it can never be replayed."

[0:45-1:05] Receipt + auditor verifier + tamper button
"Each approved payment mints a selective-disclosure receipt. The public sees a hash. An auditor given the fields and salt can verify amount and recipient — change one cent, and verification fails."

[1:05-1:20] Red-team lab
"We attacked our own desk: replay, nonce-replay, over-cap, denylisted recipient, invalid address, velocity burst. All blocked live, against the same policy engine."

[1:20-1:30] Close, honest status + links
"Settlement connects to the Heliax-hosted AnomaPay backend once builder credentials land — the app labels that honestly, no fake transaction hashes. Agent Spend Desk: agents that spend, policy that protects, privacy by default. Links in the submission."

Recording notes: screen-record the live demo at ?demo=1 for the walkthrough segments; keep cursor slow; 1080p; captions on.
