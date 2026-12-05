Amazon blocked Meta's AI shopper. Shopify let it in.

What does your Dynamics 365 contact center do when a customer's AI assistant starts the chat?

Mine now asks three questions:

1️⃣ Who's calling? A person, a declared assistant, or a bot pretending to be human
2️⃣ What's it allowed to do? A signed mandate from the real customer: scopes plus a spending limit
3️⃣ Where should it go? Human queue, AI-agent queue, or fraud review

In the demo, Maya's assistant gets a 40 refund in seconds. It asks for 150, so Maya approves it on her phone first. It tries to redeem her loyalty points, and no AI caller is allowed that.

The most useful finding for D365 folks: if your Copilot Studio agent sits on the workstream, escalations never re-run route-to-queue. Put the agent in its own queue and make that the fallback.

Built with Copilot Studio, unified routing, Dataverse and an Azure Function. Open source:
🔗 github.com/bonaniibm/agent-front-door

Full write-up on Medium (link in the comments).

Is anyone already seeing AI callers in their queues?

#Dynamics365 #CopilotStudio #ContactCenter #AIAgents #CustomerExperience
