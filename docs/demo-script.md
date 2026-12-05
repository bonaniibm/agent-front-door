# Demo voiceover script (about 100 seconds)

Recorded with `node arena/scripts/run-personas.mjs --video --personas maya,pip,ghost --out evidence/demo`
(real Dynamics 365 Contact Center chats; captions are added by the runner). Voiceover: Clipchamp text to speech,
a calm English voice at normal speed. Speed up the waiting stretches 2-4x and keep each narration block over
its scene.

| # | Scene on screen | Narration |
|---|---|---|
| 1 | Arena opens: callers on the left, chat in the middle, Maya's phone and the ledger on the right | Your next customer might not be a person. It might be their AI assistant. This is Agent Front Door, running on a real Dynamics 365 Contact Center and a Copilot Studio agent. |
| 2 | Maya, a person, checks an order and asks for a colleague | First, Maya. A person, so she gets the normal journey: order status after a postcode check, then a handover to a human. The caller class is "human", and she lands in the Human customers queue. |
| 3 | Pip starts: mandate issued, "AGENT_SESSION verified" | Now Pip, Maya's AI assistant. Pip presents a signed mandate from Maya: read orders, start returns, refunds up to 100. The Front Door verifies the signature, the expiry and that it hasn't been used before. |
| 4 | Pip gets a 40 refund at once, then asks for 150: STEP_UP_REQUIRED | Inside the mandate, Pip gets straight answers and a 40 refund in seconds. Then it asks for 150. That's over Maya's limit, so the assistant can't approve it itself. |
| 5 | Maya's phone: Approve clicked; refund issued | Maya gets the request on her phone and approves it. Only then is the refund issued. |
| 6 | Pip asks to redeem loyalty points: refused | Loyalty points are a top fraud target, so no AI caller can redeem them, mandate or not. |
| 7 | Routed to: AFD - Agent-originated | When Pip escalates, it goes to its own queue, so agent traffic is measured separately. |
| 8 | Undeclared bot: refund, then address change | Last, a bot that doesn't say it's a bot, firing a refund and an address change. Its message pattern gives it away. No account changes. |
| 9 | Routed to: AFD - Fraud review; ledger visible | It's flagged as a suspect and routed straight to Fraud review, with every decision in the ledger. |
| 10 | End card: repo URL | Who's calling, what are they allowed to do, and where should they go. The code is open source on GitHub: bonaniibm, agent-front-door. |

Word count: about 260 words, about 100 seconds at a normal pace.
