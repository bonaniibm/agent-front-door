// Writes the route-to-queue rules for the AFD Chat workstream from code, so they are the same on every rebuild.
//
//   node scripts/set-routing-rules.mjs [--url https://<org>.crm.dynamics.com] [--tenant <id>]
//
// The ruleset itself ("AFD route by caller class") is created once in the Copilot Service admin center
// (Workstream > Routing rules > Route to queues); this script replaces its rules. Queue ids come from
// .deploy/contactcenter.local.json. The rules read the afd_CallerClass context variable, which the
// Front Door agent sets before it hands a conversation over:
//   agent_suspect | agent_nuisance  -> Fraud review
//   agent_verified | agent_guest    -> Agent-originated
//   human                           -> Human customers
//   unset (a new chat)              -> the workstream's fallback queue, "AFD - Front Door agent", which holds
//                                      only the Front Door AI agent
// Why the agent sits in a queue and not on the workstream: with a workstream-level AI agent, these rules
// were not applied when the agent escalated (every chat stayed in the fallback queue). With the agent in
// the fallback queue, a new chat (no class yet) reaches the agent, and the escalation, now carrying
// afd_CallerClass, is routed by these rules.
// Unified routing picks up changed rules after a delay (Microsoft quotes up to 15 minutes).
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { args, client } from "./lib/dataverse.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const cc = JSON.parse(readFileSync(resolve(root, ".deploy", "contactcenter.local.json"), "utf8").replace(/^﻿/, ""));
const opts = args();
const { call, list } = client(opts.url ?? cc.orgUrl, opts.tenant);

const NAME = "AFD route by caller class";
const rule = (id, name, values, queueId) => `    <rule id="${id}" name="${name}">
      <logical operator="AND">
        <logical operator="OR">
${values.map((v) => `          <condition operator="==">
            <lhs type="attribute">liveworkitemcontext.afd_CallerClass</lhs>
            <rhs type="staticvalue">${v}</rhs>
          </condition>`).join("\n")}
        </logical>
      </logical>
      <action>
        <setattribute>
          <lhs type="attribute">assign_to.queue</lhs>
          <rhs type="staticvalue">{${queueId}}</rhs>
        </setattribute>
      </action>
    </rule>`;

// Queue ids in braces and a first-match policy: the shape the admin center itself writes.
const definition = `<decision hit-policy="first" version="1">
  <rules>
${rule("5e0ab385-542d-44b7-8a9d-f6da35ec30ae", "Suspect or nuisance automation", ["agent_suspect", "agent_nuisance"], cc.queues.fraudReview)}
${rule("a6a74ed4-4e00-4ed0-ba4e-b8b749a6e79e", "AI assistant acting for a customer", ["agent_verified", "agent_guest"], cc.queues.agentOriginated)}
${rule("3c1f6a52-8d0e-4b7a-9f21-6d5a0c4e7b13", "Person", ["human"], cc.queues.human)}
  </rules>
</decision>`;

const [ruleset] = await list(`msdyn_decisionrulesets?$select=msdyn_decisionrulesetid,msdyn_rulesetdefinition&$filter=msdyn_name eq '${encodeURIComponent(NAME)}'`);
if (!ruleset) throw new Error(`No ruleset named "${NAME}". Create it once in the admin center (Workstream > Route to queues).`);
if (ruleset.msdyn_rulesetdefinition === definition) {
    console.log(`= ${NAME} already up to date`);
} else {
    await call("PATCH", `msdyn_decisionrulesets(${ruleset.msdyn_decisionrulesetid})`, { msdyn_rulesetdefinition: definition });
    console.log(`~ ${NAME} rules written (allow up to 15 minutes for routing to pick them up)`);
}
