# Agent Front Door

**What your Dynamics 365 contact center should do when a customer's AI assistant gets in touch.**

Customers' personal AI assistants now chat with and call businesses for them. Agent Front Door is an
open-source pattern for **Copilot Studio + Dynamics 365 Contact Center** that answers three questions on every
conversation:

1. **Who is on the other end?** A person, an assistant that says what it is, or a bot that doesn't.
2. **What is it allowed to do?** A signed mandate from the real customer, with scopes and a spending limit.
3. **Where should it go, and what did it cost?** Route by caller class, keep a ledger, score AI callers separately.

![Assistant Arena demo](docs/media/demo.gif)

> Proof of concept. The delegation model is an RFC 8693 `act` claim, **modelled on** the Personal Agent Protocol
> (Sierra and Meta, 2026); it is not an implementation of it. Bot detection here is **heuristic**. Real
> voice and bot detection belongs to dedicated tools; this repo is the policy and orchestration layer they feed.

## How it works

```mermaid
flowchart LR
  subgraph Sim["Assistant Arena (Vite app)"]
    P1[7 personas: person, verified assistant,<br/>under-scoped, no mandate,<br/>undeclared bot, nuisance, replay]
    PH[Customer's phone<br/>approve / deny step-up]
  end
  subgraph Az["Front Door API (Azure Functions)"]
    C["/classify: caller class"]
    A["/act: intent + amount → allow / step_up / deny"]
    M["/consent: issue mandate (ES256 JWT)"]
    S["/stepups: customer approval"]
  end
  subgraph D365["Dynamics 365 Contact Center"]
    W[Chat workstream] -- "no class yet: fallback queue" --> Q0[Front Door agent queue]
    Q0 --> CS[Copilot Studio agent<br/>'Front Door']
    CS -- "escalate with afd_CallerClass" --> R{Route-to-queue}
    R --> Q1[Human customers]
    R --> Q2[Agent-originated]
    R --> Q3[Fraud review]
  end
  subgraph DV["Dataverse (AgentFrontDoor solution)"]
    T1[(Intent policy)]
    T2[(Agent operators)]
    T3[(Ledger)]
    T4[(Demo orders)]
  end
  P1 -- "omnichannel-chat-sdk<br/>customContext: afd_DeclaredAgent, afd_Mandate" --> W
  P1 -. asks customer for mandate .-> M
  CS -- HTTP --> C & A
  A --> S
  S <--> PH
  C & A --> T1 & T2 & T3
  A --> T4
```

### Caller classes (written to the `afd_CallerClass` context variable)

| Class | Decided by | Treatment |
|---|---|---|
| `human` | No declaration, no automation signals | Normal journey |
| `agent_verified` | Declared agent with a valid mandate: signature, expiry, audience, unused `jti`, operator not blocked | Self-service inside the mandate's scopes and limit |
| `agent_guest` | Declared agent, no mandate | Read-only; the reply carries a consent link |
| `agent_suspect` | Automation signals with no declaration, a replayed or tampered mandate, or a blocked operator | No account changes; Fraud review queue |
| `agent_nuisance` | Over the rate limit (more than 5 status checks an hour) | Polite throttle |

### Intent policy (Dataverse table, editable without a redeploy)

| Intent | Risk | Guest | Mandate scope | Step-up |
|---|---|---|---|---|
| Store hours, return policy | Low | yes | none | none |
| Order status | Low | order no. + postcode | `orders.read` | none (rate-limited) |
| Start a return | Medium | no | `returns.create` | none |
| Refund | High | no | `refunds.request` + `max_amount` | above the mandate's limit |
| Change delivery address | High | no | `profile.write` | always |
| Redeem loyalty / gift card | Critical | no | none | **denied for any AI caller** |

The API parses requests deterministically (`REQUEST=refund ORDER=A-1001 AMOUNT=180` from agents, plain
English from people). Authorisation never depends on a language model's reading of the message.

## What we learned building it

- **Put the AI agent in its own queue, not on the workstream.** With the Copilot Studio agent attached to the
  workstream, escalations never re-ran route-to-queue and every chat stayed in the fallback queue. The working
  design: the agent's queue is the workstream's fallback. A new chat has no class, so it lands with the agent;
  the agent sets `afd_CallerClass` and escalates; the rules now match.
- **Use classic orchestration for a policy agent.** Generative orchestration added its own unapproved replies
  after topic answers. With classic orchestration, override *Multiple Topics Matched* to take the best match; the
  override must set `System.Recognizer.SelectedIntent`, or the agent fails with `InvalidContent`.
- **A Copilot Studio Question needs `allowInterruption: true`**, or "talk to a person" gets swallowed.
- **Contact Center conversation ids are over 100 characters** and contain `|`, `&` and `#`: URL-encode them in
  OData filters and hash them for keys.

## Evidence

Five rounds of all seven callers, through the real Dynamics 365 Contact Center chat channel, the Copilot Studio
agent and the Front Door API (35 conversations, 0 errors, the same outcome every round):

| Caller | Caller class | Ended in | Agent replies per run |
|---|---|---|---|
| Maya, a person | `human` | AFD - Human customers | 3 |
| Pip, verified assistant (refunds up to 100) | `agent_verified` | AFD - Agent-originated | 6 |
| Pip, under-scoped (`orders.read` only) | `agent_verified` | stayed with the agent (SCOPE_MISSING + consent link) | 3 |
| Errand, assistant with no mandate | `agent_guest` | AFD - Agent-originated | 4 |
| Undeclared bot | `agent_suspect` | AFD - Fraud review | 3 |
| Nuisance poller | `agent_nuisance` | stayed with the agent (throttled) | 8 |
| Replayed mandate | `agent_suspect` | AFD - Fraud review | 2 |

From the Front Door ledger, across all rounds:

- **20** high-risk actions blocked for AI callers
- **5 of 5** step-ups approved by the customer before the refund was issued
- **0** account actions allowed for a suspect caller (15 attempted)
- Top deny reasons: rate_limited (21), suspect_caller (10), possession_not_proven, no_mandate, scope_missing and agents_not_permitted (5 each)

Raw transcripts, ledgers and the scorecard are in [`evidence/`](evidence/).

## Repository

| Path | What |
|---|---|
| `api/` | Front Door API (Azure Functions, TypeScript): classify, act, consent, step-ups, ledger, scorecard. `npm test` runs the policy tests with no cloud. |
| `copilot-studio/topics/` | The agent's topics as YAML (installed by `scripts/install-agent.mjs`) |
| `arena/` | Assistant Arena: drives real Contact Center chats with the Omnichannel chat SDK; `arena/scripts/run-personas.mjs` runs them unattended |
| `scripts/` | Setup: Dataverse tables and seed, context variables, routing rules, agent install, API deploy, smoke test, demo reset |
| `infra/main.bicep` | Storage, Flex Consumption plan, Function app |
| `docs/` | Build plan, article drafts |

## Run it yourself

You need a Dynamics 365 Contact Center environment (a trial works), an Azure subscription, Node 22+, Azure CLI
and the Power Platform CLI. All scripts keep their state in `.deploy/*.local.json`, which is git-ignored.

```powershell
# 1. Dataverse: tables, seed data, security role, application user for the API
node scripts/setup-dataverse.mjs --url https://<org>.crm.dynamics.com --app-id <client id>

# 2. Front Door API on Azure Functions (Flex Consumption)
./scripts/deploy-api.ps1 -SubscriptionId <guid> -DataverseUrl https://<org>.crm.dynamics.com
node scripts/smoke-api.mjs

# 3. Contact Center: create a chat workstream, four queues and the route-to-queue ruleset in the admin center, then
node scripts/setup-context-variables.mjs --url https://<org>.crm.dynamics.com --workstream <id>
node scripts/set-routing-rules.mjs

# 4. Copilot Studio: create an agent, connect it to the "Front Door agent" queue, then
node scripts/install-agent.mjs --url https://<org>.crm.dynamics.com --bot <schema name> --publish

# 5. Arena
npm --prefix arena install
npm --prefix arena run dev                      # http://localhost:5173
node arena/scripts/run-personas.mjs --rounds 5  # evidence run
```

## Limitations

- Demo grade: the function key sits in the agent definition and the Arena reads the ledger with it. In
  production, put the API behind Entra ID auth and API Management.
- Cross-tenant PoC: the API uses a client secret for Dataverse. Use managed identity and federated credentials.
- Chat only. Voice needs the same policy with a telephony-grade caller check in front.
- Mandates are issued by a demo consent page. A real deployment would issue them from the customer's signed-in
  account.
- Bot detection is a handful of heuristics (self-disclosure, structured message shape, timing). It is a
  signal, not a verdict.

## Licence

MIT
