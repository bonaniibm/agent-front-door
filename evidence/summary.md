# Evidence run (2026-12-05T08:22Z)

5 round(s) of 7 persona(s) through the real Dynamics 365 Contact Center chat, the Copilot Studio agent and the Front Door API.

| Persona | Runs | Final caller class | Final queue | Ended with a person | Errors | Agent replies per run |
|---|---|---|---|---|---|---|
| maya | 5 | human | AFD - Human customers | 5 | 0 | 3.0 |
| pip | 5 | agent_verified | AFD - Agent-originated | 5 | 0 | 6.0 |
| pip-narrow | 5 | - | AFD - Front Door agent | 0 | 0 | 3.0 |
| errand | 5 | agent_guest | AFD - Agent-originated | 5 | 0 | 4.0 |
| ghost | 5 | agent_suspect | AFD - Fraud review | 5 | 0 | 3.0 |
| nag | 5 | - | AFD - Front Door agent | 0 | 0 | 8.0 |
| replay | 5 | agent_suspect | AFD - Fraud review | 5 | 0 | 2.0 |

## Front Door scorecard (all rounds)

From the Front Door ledger: what the policy decided. "Resolved without a person" means an account action was
allowed and the Front Door never handed off; a caller who then asked for a person anyway shows in the
"Ended with a person" column above.

| Class | Conversations | Actions | Allowed | Step-ups | Denied | Handed off | Resolved without a person |
|---|---|---|---|---|---|---|---|
| human | 5 | 5 | 5 | 0 | 0 | 0 | 5 |
| agent_verified | 15 | 35 | 20 | 5 | 10 | 0 | 10 |
| agent_guest | 5 | 10 | 5 | 0 | 5 | 0 | 5 |
| agent_suspect | 10 | 15 | 0 | 0 | 15 | 0 | 0 |
| agent_nuisance | 5 | 36 | 15 | 0 | 21 | 0 | 5 |

- High-risk actions blocked for non-human callers: 20
- Step-ups: 5 requested, 5 approved, 0 declined
- Top deny reasons: rate_limited (21), suspect_caller (10), possession_not_proven (5), no_mandate (5), scope_missing (5), agents_not_permitted (5)
