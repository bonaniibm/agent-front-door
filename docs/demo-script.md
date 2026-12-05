# Demo video and voiceover (2:39)

Recorded with `node arena/scripts/run-personas.mjs --video --personas maya,pip,ghost --out evidence/demo`
(real Dynamics 365 Contact Center chats; captions are added by the runner), then edited in Clipchamp:
the recording, a 12-second end card (`docs/media/endcard.png`), and text-to-speech voiceover clips
(English (UK), "Ada Dragon HD") placed on each scene. Export: 1080p MP4.

| Starts | Scene on screen | Voiceover |
|---|---|---|
| 0:00 | Arena opens; Maya checks an order, asks for a colleague, routed to Human customers | Your next customer might not be a person. It might be their AI assistant. This is Agent Front Door, running on a real Dynamics 365 Contact Center and a Copilot Studio agent. First, Maya. She's a person, so she gets the normal journey: an order check with her postcode, then a handover to a colleague. Her caller class is human, and she lands in the Human customers queue. |
| 0:53 | Pip: mandate issued, AGENT_SESSION verified, 40 refund, asks for 150 | Now Pip, Maya's AI assistant. Pip presents a signed mandate from Maya: read orders, start returns, and refunds up to 100. The Front Door checks the signature, the expiry, and that the mandate hasn't been used before. Inside the mandate, Pip gets a 40 refund in seconds. Then it asks for 150. That's over Maya's limit, so the assistant can't approve it on its own. |
| 1:25 | Approved on Maya's phone, refund issued, loyalty redemption refused | So Maya got the request on her phone and approved it. Only then was the refund issued. Next, Pip tries to redeem her loyalty points. Those are a favourite fraud target, so no AI caller can redeem them, mandate or not. |
| 1:43 | Routed to: AFD - Agent-originated | When Pip escalates, it lands in its own queue, Agent-originated, so AI traffic is measured separately. |
| 1:53 | Undeclared bot: refund, then address change | Last, a bot that doesn't say it's a bot. It goes straight for a refund and an address change. Its message pattern gives it away, and it isn't allowed to change anything on the account. |
| 2:20 | Routed to: AFD - Fraud review | It's flagged as a suspect and routed straight to Fraud review, with every decision in the ledger. |
| 2:27 | End card with the repo link | Who's calling, what are they allowed to do, and where should they go. Agent Front Door is open source on GitHub. |
