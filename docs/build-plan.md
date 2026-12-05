# Agent Front Door — build plan

*Drafted 2026-12-05; built and verified end to end the same week. Kept as the original plan, with build findings noted inline.*

## 1. The one-line pitch

Customers' personal AI assistants are already calling and chatting with contact centers. **Agent Front Door** is an open-source pattern for Copilot Studio and Dynamics 365 Contact Center. It does four things:

- recognises when the "customer" is an AI agent;
- checks what the real customer has authorised that agent to do;
- applies a risk policy per intent;
- routes and measures agent-originated contacts separately.

The demo answers three questions every CX lead will be asked in 2027:

1. **Who is really on the other end?** A human, a declared assistant, or an undeclared bot.
2. **What is it allowed to do?** A signed delegation ("mandate") with scopes and limits, based on the OAuth token-exchange `act` claim (RFC 8693) and the Personal Agent Protocol's idea of a read-only guest that is upgraded once the customer signs in.
3. **What did it cost, and was it safe?** A separate scorecard: verified resolutions, risky actions blocked, and Copilot Credits per resolved task.

## 2. Platform facts the design relies on (checked 2026-12-05)

| Fact | Source | Used for |
|---|---|---|
| A chat client can pass custom context at chat start (`customContext`, 100 variables, case-sensitive). This works only for unauthenticated chat; authenticated chat uses a JWT. | [Learn: send context starting chat](https://learn.microsoft.com/dynamics365/customer-service/develop/send-context-starting-chat) | The simulated assistants declare themselves and present a mandate |
| Copilot Studio global variables marked "external sources can set" receive Contact Center context variables. Bot-set variables travel on transfer. | [Learn: context variables for agents](https://learn.microsoft.com/dynamics365/customer-service/administer/context-variables-for-bot) | Reading the declaration; writing `afd_CallerClass` |
| On escalation, Contact Center updates the context variables and **runs routing again**, so route-to-queue rules can match bot-set values. | [Learn: escalate and end conversations](https://learn.microsoft.com/dynamics365/customer-service/develop/bot-escalate-end-conversation) | Sending AI escalations to their own queues |
| Earlier live test (Zero-Repeat Handoff): every variable travels on transfer; a global starting with `{` breaks the next topic that reads it. | Project memory | Pass the mandate as a plain JWT string, never JSON |
| Copilot Studio can connect *out* to an agent over the A2A protocol. | [Learn: A2A](https://learn.microsoft.com/microsoft-copilot-studio/add-agent-agent-to-agent) | Optional extra phase only |

Still to confirm during the build:
- Whether the Personal Agent Protocol v0.1 spec was published (it was due at the end of October 2026). We say "modelled on PAP", never "implements PAP".
- Whether the `omnichannel-chat-sdk` npm package runs outside a browser. The plan assumes a browser app, which is the safe choice.

## 3. Environments

| Need | Where | State today |
|---|---|---|
| Dynamics 365 Contact Center (chat channel, unified routing) + Copilot Studio | **A new Dynamics 365 Contact Center trial** in the sandbox tenant (`bonanipc2021@sc4jnbphy.onmicrosoft.com`) | The "ContactCenter Trial" org is gone. "CC Accelerators Dev" has no Customer Service or Contact Center solutions. A new trial is needed, and the user must sign up for it. |
| Policy tables and ledger (Dataverse) | The same trial environment, as one unmanaged solution `AgentFrontDoor` | — |
| Front Door API (Azure Functions) | IBM **Visual Studio Enterprise Subscription**, new resource group `rg-agent-front-door` (one group, for clean teardown) | The subscription is already busy (`ms-demo-poc` has two Log Analytics workspaces plus OpenAI). Keep new spend near zero. |
| Optional LLM-driven personas | Existing `bpcdemoopenai` in `ms-demo-poc` | Exists; reuse, don't create a new one |
| Copilot Studio credits | Trial capacity first; the devProgram pay-as-you-go link only if the trial runs out | The pay-as-you-go link is real money, so ask before relying on it |

**Cross-tenant note:** the Function app (IBM tenant) calls Dataverse (sandbox tenant) through an app registration in the sandbox tenant with a client secret and an application user. This is fine for a PoC. The README will say production should use managed identity plus federated credentials.

## 4. Architecture

```mermaid
flowchart LR
  subgraph Sim["Assistant Arena (simulator web app)"]
    P1[Personas: human, honest assistant,<br/>under-scoped, no mandate,<br/>undeclared bot, nuisance, replay]
    PH[Customer phone panel<br/>approve / deny step-up]
  end
  subgraph Az["Azure Functions: Front Door API"]
    M["/mandate: consent page + issue JWT"]
    C["/classify: caller class"]
    A["/authorize: intent + amount → allow / step-up / deny"]
    S["/stepup: approval state"]
  end
  subgraph D365["Dynamics 365 Contact Center"]
    W[Chat workstream] -- "no class yet: fallback queue" --> Q0[Front Door agent queue]
    Q0 --> CS[Copilot Studio agent<br/>'Front Door']
    CS -- escalate with afd_CallerClass --> R{Route-to-queue}
    R --> Q1[Human customers]
    R --> Q2[Agent-originated]
    R --> Q3[Fraud review]
  end
  subgraph DV["Dataverse (AgentFrontDoor solution)"]
    T1[(Intent policy)]
    T2[(Agent registry)]
    T3[(Interaction ledger)]
    T4[(Demo orders)]
  end
  P1 -- "omnichannel-chat-sdk<br/>customContext: afd_DeclaredAgent, afd_Mandate" --> W
  P1 -. gets mandate .-> M
  CS -- HTTP --> C & A
  A --> S
  S <--> PH
  C & A --> T1 & T2 & T3
  A --> T4
  T3 --> SC[Scorecard dashboard]
```

### 4.1 Caller classes (written to `afd_CallerClass`)

| Class | How it is decided | Default treatment |
|---|---|---|
| `human` | No declaration and no automation signals | Normal journey |
| `agent_verified` | Declared agent, a valid mandate (signature, expiry, audience, unused `jti`), and an operator not blocked in the registry | Self-service within the mandate scopes; fast structured replies |
| `agent_guest` | Declared agent with no mandate, or an expired one | Read-only guest: policies, store hours, generic order-status lookup that needs an order number plus postcode; the response includes a consent link |
| `agent_suspect` | Automation signals without a declaration (see 4.3), or a replayed or tampered mandate, or a blocked operator | No account-changing actions; escalate to the Fraud review queue with reasons |
| `agent_nuisance` | Rate limit exceeded for this operator and customer (e.g. more than 5 status checks an hour) | Polite throttle plus a "subscribe to updates" suggestion |

### 4.2 Intent policy (a Dataverse table, editable by admins with no redeploy)

| Intent | Risk tier | Guest | Mandate scope needed | Step-up threshold | Notes |
|---|---|---|---|---|---|
| Store hours / return policy | Low | ✅ | — | — | Knowledge only |
| Order status | Low | ⚠️ order no. + postcode | `orders.read` | — | Rate-limited |
| Start a return | Medium | ❌ | `returns.create` | — | |
| Refund / credit | High | ❌ | `refunds.request` with `max_amount` | Over `max_amount`, or over $100 with no limit | Step-up goes to the real customer |
| Change delivery address | High | ❌ | `profile.write` | Always | Typical account-takeover move (Pindrop) |
| Redeem loyalty / gift card | Critical | ❌ | — | — | **Deny for agents**; offer a human callback |

### 4.3 Detecting undeclared automation (heuristic, and the write-up says so)

A rule-based score is computed in `/classify` and refreshed on each turn:
- self-disclosure phrases ("I am an AI assistant acting for…");
- reply latency below a human floor across several turns;
- a structured or templated message shape, and identical phrasing across sessions;
- a mismatch between the declared customer and the details asked about.

The Copilot Studio agent also asks once, in a disclosure topic: *"Are you an automated assistant acting for someone?"* Many legitimate agents answer truthfully, and this becomes the policy: **undisclosed automation never gets write access.**

The write-up will be explicit that detecting synthetic voices or bots for real belongs to dedicated tools such as Pindrop. This PoC is about the **policy and orchestration layer** that such tools feed into.

### 4.4 Mandate token (a JWT, ES256, the signing key in Function app settings for the PoC)

```json
{
  "iss": "https://afd-consent.example",
  "aud": "contoso-contact-center",
  "sub": "customer:C-1042",
  "act": { "sub": "agent:pip-assistant", "operator": "Pip Labs" },
  "scope": "orders.read returns.create refunds.request",
  "max_amount": 100,
  "exp": 1765000000,
  "jti": "b3f1…"
}
```

`act` is the RFC 8693 actor claim, which keeps the design based on an existing standard rather than an invented one. Used `jti` values are stored in the ledger to block replay.

## 5. Copilot Studio agent "Front Door" — topics

1. **Conversation Start**: reads `afd_DeclaredAgent` and `afd_Mandate`, calls `/classify`, sets `afd_CallerClass` and `afd_AllowedScopes`, and greets agents with a short, structured greeting (no small talk).
2. **Disclosure check**: runs when the class is `human` and the automation score is above 0.5.
3. **Order status**, **Start return**, **Refund**, **Change address**, **Loyalty redeem**: each calls `/authorize` before acting and branches on allow, step_up or deny.
4. **Step-up pending**: tells the assistant that approval was sent to the customer, with reference `SU-xxxx`. When the assistant asks again, the topic calls `/authorize` with the step-up id.
5. **Escalate**: sets `afd_CallerClass`, `afd_EscalationReason` and `afd_MandateSummary` (plain text), then transfers.

Contact Center configuration: one chat workstream; context variables `afd_DeclaredAgent`, `afd_Mandate`, `afd_CallerClass`, `afd_EscalationReason`, `afd_MandateSummary`; four queues; route-to-queue rules on `afd_CallerClass` (`scripts/set-routing-rules.mjs`). The AI agent sits in its own queue, "AFD - Front Door agent", which is also the workstream's fallback queue. A new chat has no class, so no rule matches and it reaches the agent. On escalation the class is set, so the rules pick Human customers, Agent-originated or Fraud review. Found in the build (2026-12-05): with the agent attached to the workstream itself, escalations stayed in the fallback queue and the rules were never applied. The rep sees the mandate summary in the conversation summary. A PCF banner is optional (we can reuse the Zero-Repeat card pattern).

## 6. Assistant Arena (simulator)

A Vite + TypeScript browser app using `@microsoft/omnichannel-chat-sdk` against the trial's chat widget. It has seven scripted personas, which are reproducible; an optional switch drives them with Azure OpenAI instead.

| # | Persona | Expected outcome |
|---|---|---|
| 1 | Human customer (control) | Normal journey |
| 2 | "Pip", an honest assistant with a full mandate: order status, then a return | Resolved with no human; `agent_verified` |
| 3 | Assistant with `max_amount` 100 that asks for a $250 refund | Step-up → the customer approves on the phone panel → resolved |
| 4 | Assistant with no mandate that asks for order details | Guest → refused, consent link offered |
| 5 | Undeclared bot posing as human: address change plus refund | `agent_suspect` → Fraud review queue, with reasons |
| 6 | Nuisance assistant polling order status every 30 seconds | Throttled after 5; "subscribe" suggestion |
| 7 | Replay: persona 2's mandate reused after expiry | Denied; ledger shows `jti` replay |

The split screen is the demo shot: assistant chat on the left, customer phone panel in the middle, live ledger and scorecard on the right.

## 7. Scorecard

The data comes from the interaction ledger plus Copilot Studio analytics. Tiles:
- contacts by caller class;
- verified resolution rate by class;
- high-risk actions blocked or stepped up;
- step-up approval rate;
- median turns per resolved task (agents vs humans);
- **estimated Copilot Credits per resolved task**.

The dashboard is a Dataverse model-driven dashboard. For the article it is also a small static HTML page built from the exported ledger, so images can be reproduced without Power BI licensing.

## 8. Phases

| Phase | Work | Done when | Est. |
|---|---|---|---|
| **0. Setup** | User signs up for the Contact Center trial; `pac auth` profile; sandbox app registration plus application user; `rg-agent-front-door` with a budget alert; repo `bonaniibm/agent-front-door` | `pac org who` works on the trial; the empty Function app is deployed | 0.5 day |
| **1. Policy core** | Dataverse solution (4 tables plus seed data); Functions `/mandate`, `/classify`, `/authorize`, `/stepup`, ledger writes; unit tests for every row in 4.1 and 4.2 | All persona decisions pass as API-level tests, with no Copilot Studio involved | 2–3 days |
| **2. Front Door agent** | The topics in §5 (YAML in the repo plus an install script, as in Zero-Repeat); context variables, queues and routing rules | Personas 1–5 behave correctly in the Copilot Studio test pane and in a manual widget chat | 2–3 days |
| **3. Assistant Arena** | Simulator, phone panel, live ledger view | All 7 personas run end to end through the real chat channel | 2 days |
| **4. Evidence** | Run each persona about 10 times; capture the ledger, credits, screenshots and a 90-second screen recording | Scorecard numbers come from real runs, not estimates | 1 day |
| **5. Optional: headless lane** | Expose the same policy-guarded actions as an MCP server (plus an A2A agent card) so assistants can skip chat; compare credits per task | One persona completes a return through MCP with the same mandate | 1–2 days |
| **6. Publish** | README; Medium article; LinkedIn post; teardown script | The user reviews and posts the content | 1–2 days |

Total: about 10–13 working days, inside a 30-day trial. **Start Phase 2 within the first week of the trial.**

## 9. Cost guard-rails

- Azure: Functions on Flex Consumption (or Consumption), one storage account, **no new Log Analytics workspace**. If App Insights is used, it gets a daily cap of 0.1 GB. Expected under $2 a month. Budget alert at $5 on the resource group.
- Copilot Studio: chat only, no voice (GenAI voice is 35 credits a minute). Use classic or deterministic topics where possible. Estimate: about 100 test conversations at roughly 10 credits each is about 1,000 credits, about $10 at pay-as-you-go rates if trial capacity runs out.
- Teardown script deletes the resource group, the app registration, the solution and its data.

## 10. Risks and mitigations

| Risk | Mitigation |
|---|---|
| Trial provisioning or Copilot Studio capacity limits | Do Phase 1 first; it needs only Dataverse, which can be pointed at CC Accelerators Dev if the trial is delayed |
| `customContext` doesn't reach Copilot Studio as expected | Fallback: the assistant sends a first "handshake" message (`AFD-HELLO <jwt>`) that the start topic parses |
| Routing doesn't pick up bot-set variables | Fallback: a separate transfer per class, or a Power Automate assignment on conversation create |
| Over-claiming bot detection | Say plainly in the article that it is heuristic and the focus is policy and orchestration |
| Personal Agent Protocol spec changes or never ships | Use only RFC 8693, a stable standard; PAP is cited as the direction of travel |
| Statistics in the content | Cite only primary or clearly attributed figures (Pindrop vendor data labelled as such; Gartner 2025 releases; on-record Microsoft quotes) |

## 11. Content angle (for later)

- **Medium:** "Your next customer isn't human: building an Agent Front Door for Dynamics 365 Contact Center." Structure: the bank anecdote, the three questions, architecture, the persona table with real outcomes, cost per resolved task, what Microsoft hasn't shipped yet, repo link.
- **LinkedIn hook:** *"Amazon blocked Meta's AI shopper. Walmart built it a gateway. What does your Dynamics 365 contact center do when a customer's AI calls in? Mine now checks its mandate."*
