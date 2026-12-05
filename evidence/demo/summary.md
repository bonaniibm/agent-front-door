# Evidence run (2026-12-05T10:27Z)

1 round(s) of 3 persona(s) through the real Dynamics 365 Contact Center chat, the Copilot Studio agent and the Front Door API.

| Persona | Runs | Final caller class | Final queue | Ended with a person | Errors | Agent replies per run |
|---|---|---|---|---|---|---|
| maya | 1 | human | AFD - Human customers | 1 | 0 | 3.0 |
| pip | 1 | agent_verified | AFD - Agent-originated | 1 | 0 | 6.0 |
| ghost | 1 | agent_suspect | AFD - Fraud review | 1 | 0 | 3.0 |

## Front Door scorecard (all rounds)

From the Front Door ledger: what the policy decided. "Resolved without a person" means an account action was
allowed and the Front Door never handed off; a caller who then asked for a person anyway shows in the
"Ended with a person" column above.

| Class | Conversations | Actions | Allowed | Step-ups | Denied | Handed off | Resolved without a person |
|---|---|---|---|---|---|---|---|
| human | 1 | 1 | 1 | 0 | 0 | 0 | 1 |
| agent_verified | 1 | 5 | 3 | 1 | 1 | 0 | 1 |
| agent_guest | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| agent_suspect | 1 | 2 | 0 | 0 | 2 | 0 | 0 |
| agent_nuisance | 0 | 0 | 0 | 0 | 0 | 0 | 0 |

- High-risk actions blocked for non-human callers: 2
- Step-ups: 1 requested, 1 approved, 0 declined
- Top deny reasons: suspect_caller (1), possession_not_proven (1), agents_not_permitted (1)
