# Your next customer isn't human

## Building an Agent Front Door for Dynamics 365 Contact Center and Copilot Studio: who's calling, what it's allowed to do, and where it should go

On 20 September 2026 Amazon started blocking Meta's new shopping assistant, Muse. Amazon's complaints, as
reported by [Axios](https://www.axios.com/2026/09/21/amazon-meta-muse-ai-agentic-shopping) and
[GeekWire](https://geekwire.com/2026/amazon-blocks-metas-muse-ai-assistant-in-new-standoff-over-agentic-shopping):
Meta never told Amazon that Muse would visit, the agent doesn't identify itself, and it appears to handle
customer credentials. Within days, Shopify had opened its stores to the same assistant.

Two retailers looked at the same AI customer and made opposite calls. Most contact centers haven't made a call
at all.

They will have to. At Ignite in November, Microsoft's Dynamics 365 Contact Center leadership said personal AI
agents are already having a material impact for many customers, and that most of them want to know when an agent
is on the line so they can treat it differently
([CX Today](https://cxtoday.com/both-sides-of-the-call-are-going-agentic-microsoft-wants-the-middle)). Pindrop,
which sells caller-verification tools, reports 1.88 million AI-agent callers detected between July and October
2026, labelling 94% of them legitimate. That is vendor data, but the direction is clear.

What Microsoft hasn't shipped yet is a pattern for it. So I built one.

**[GIF: docs/media/demo.gif]**

## Three questions for every conversation

Every contact center now needs answers to three questions, on every chat and call:

1. **Who is on the other end?** A person, an AI assistant that says what it is, or a bot that doesn't.
2. **What is it allowed to do?** Not what the bot claims: what the real customer has authorised.
3. **Where should it go, and what did it cost?** AI callers need their own queue and their own numbers.

Agent Front Door answers all three with parts every Dynamics 365 team already has: a Copilot Studio agent,
unified routing, Dataverse and a small Azure Function.

**[IMAGE: docs/media/arch.png — Agent Front Door architecture]**

## 1. Who is calling? Five caller classes

The first thing the Copilot Studio agent does is call the Front Door API, which puts the caller in one of five
classes and writes it to a Contact Center context variable, `afd_CallerClass`:

- **human**: no declaration and no automation signals. Normal journey.
- **agent_verified**: an assistant that declares itself *and* presents a valid mandate from the customer.
- **agent_guest**: an honest assistant with no mandate. Read-only, plus a link the customer can use to grant one.
- **agent_suspect**: automation signals with no declaration, or a replayed or tampered mandate.
- **agent_nuisance**: an assistant that keeps polling. More than five status checks in an hour gets a polite throttle.

**[IMAGE: docs/media/flow.png — How a caller is classified and what it may do]**

Undeclared bots are caught with simple heuristics: structured message shapes, going straight to high-risk
requests, no conversational markers. I want to be clear that this part is heuristic. Spotting synthetic voices
and sophisticated bots is a job for dedicated tools. The point of Agent Front Door is the layer those tools feed:
**undisclosed automation never gets write access.**

## 2. What is it allowed to do? A signed mandate

A legitimate assistant presents a mandate: a short-lived, signed token from the customer saying what this agent
may do for them.

```json
{
  "sub": "customer:C-1042",
  "act": { "sub": "agent:pip-assistant", "operator": "Pip Labs" },
  "scope": "orders.read returns.create refunds.request",
  "max_amount": 100,
  "exp": 1765000000,
  "jti": "b3f1…"
}
```

The `act` (actor) claim comes from OAuth token exchange (RFC 8693), an existing standard. The idea of starting an
agent as a read-only guest and upgrading it once the customer signs in is modelled on the Personal Agent
Protocol that Sierra and Meta announced in October. Modelled on, not an implementation of: that spec is still
moving.

The assistant passes the mandate when the chat starts, through the Omnichannel chat SDK's `customContext`. The
Front Door checks the signature, expiry and audience, and records the token id so it can't be replayed.

Then every request goes through a per-intent policy that lives in a Dataverse table, so an admin can change it
without a redeploy:

| Intent | Risk | AI guest | Verified assistant |
|---|---|---|---|
| Store hours, return policy | Low | ✅ | ✅ |
| Order status | Low | with order no. + postcode | ✅ (rate-limited) |
| Start a return | Medium | ❌ | needs `returns.create` |
| Refund | High | ❌ | up to the mandate's limit, then the customer approves |
| Change delivery address | High | ❌ | always needs the customer's approval |
| Redeem loyalty points or gift cards | Critical | ❌ | ❌ never for any AI caller |

That last row matters. Loyalty points and gift cards are where fraud goes, so no AI caller gets them, whatever its
mandate says.

Parsing is deterministic. Assistants send `REQUEST=refund ORDER=A-1001 AMOUNT=150` and people write normally;
both go through the same code. Authorisation never depends on a language model's reading of a message.

## 3. Where should it go? Routing by caller class

When the conversation needs a person, the agent escalates with `afd_CallerClass` set, and route-to-queue rules
send it to **Human customers**, **Agent-originated** or **Fraud review**. Your representatives know before they
say hello whether they're talking to Maya or to Maya's assistant.

This was the hardest part of the build, and the most useful thing I learned:

> **If you attach the Copilot Studio agent to the workstream, escalations don't re-run route-to-queue.**
> Every chat stayed in the fallback queue, whatever the agent had set. The rules themselves were fine; with the
> agent detached, a chat with the class preset routed correctly.

The fix: give the agent its own queue and make that queue the workstream's fallback. A new chat has no class yet,
so no rule matches and it lands with the agent. The agent classifies the caller, sets the variable and escalates,
and now the rules match. If you've ever wondered why your bot's context variables never seem to reach routing,
try this.

Two more lessons from the build:

- **Use classic orchestration for a policy agent.** With generative orchestration on, the agent sometimes added
  its own unapproved reply after a topic had answered. That's the last thing you want in front of a refund.
- **In classic mode, override "Multiple Topics Matched"** to take the best match, and make the override set
  `System.Recognizer.SelectedIntent`. Without it, the agent fails with `InvalidContent`.

## The demo: seven callers, one real contact center

The repo includes an **Assistant Arena**: a small web app that drives real Dynamics 365 Contact Center chats
through the Omnichannel chat SDK, with a "customer's phone" for approvals and a live ledger.

- **Maya**, a person, checks an order and asks for a colleague: *human*, Human customers queue.
- **Pip**, Maya's assistant with a mandate (refunds up to 100), gets a 40 refund at once. It then asks for 150,
  so Maya gets an approval on her phone, and only then is the refund issued. Its loyalty-point request is refused.
- **Pip, under-scoped**, tries to start a return without `returns.create`: refused, with a consent link.
- **Errand**, an honest assistant with no mandate, can look up an order but can't refund. Its customer gets a link.
- **An undeclared bot** fires a refund and an address change: *agent_suspect*, Fraud review queue.
- **A nuisance poller** asks "where is it now?" again and again: throttled after five.
- **A replayed mandate** is caught on the token id: *agent_suspect*.

**[IMAGE: docs/media/stepup.png — Pip asks for a 150 refund; its mandate allows 100, so Maya approves on her phone first]**

**[IMAGE: docs/media/fraud-review.png — An undeclared bot goes straight for a refund and an address change, and is routed to Fraud review]**

I ran all seven callers five times through the real chat channel: 35 conversations, no errors, and the same outcome every round.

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

Every decision lands in a ledger, and the scorecard splits outcomes by caller class: what was allowed, stepped up,
denied and handed off. The agent uses only classic topics, the cheapest tier on Microsoft's
[Copilot Credits rate table](https://learn.microsoft.com/microsoft-copilot-studio/requirements-messages-management).

## What this isn't

- **It isn't bot detection.** The heuristics are a signal, not a verdict. Put a real detector in front, especially
  on voice.
- **It isn't PAP.** It is modelled on the same idea, using a standard (RFC 8693) that won't change under you.
- **It isn't production-ready.** The function key sits in the agent definition, mandates come from a demo consent
  page, and the API reaches Dataverse with a client secret. The README lists what to change.

## Try it

Everything is open source: the Front Door API, the Copilot Studio topics, the routing scripts and the Arena.

**GitHub: [github.com/bonaniibm/agent-front-door](https://github.com/bonaniibm/agent-front-door)**

A Dynamics 365 Contact Center trial and an Azure subscription are enough to run it.

Your customers' assistants are already on their way. Amazon chose a wall and Shopify chose an open door. The
better option for a contact center is a front door: one that knows who's calling, checks what they're allowed to
do, and asks the customer when it matters.

*If you're seeing AI callers in your own contact center, I'd like to hear how you're handling them.*

---

*Tags: Dynamics 365, Copilot Studio, Contact Center, AI Agents, Customer Experience*
