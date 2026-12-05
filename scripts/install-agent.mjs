#!/usr/bin/env node
/**
 * Installs the Front Door topics into a Copilot Studio agent (standard orchestration) through the Dataverse
 * Web API: the same botcomponent records the Copilot Studio code editor saves. Re-running updates them.
 *
 *   node scripts/install-agent.mjs --url https://<org>.crm.dynamics.com --bot afd_FrontDoor [--tenant <id>] [--publish]
 *
 * Front Door API URL and function key: --api-url / --api-key, or .deploy/azure.local.json (written by deploy-api.ps1).
 * Note: the key ends up in the agent definition. Fine for a demo; in production put the API behind
 * Entra ID auth or a connector with a secured connection instead.
 */
import { readFileSync, existsSync, writeFileSync, mkdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { args, client } from "./lib/dataverse.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const a = args();
if (!a.url || !a.bot) {
    console.error("Usage: node scripts/install-agent.mjs --url https://<org>.crm.dynamics.com --bot <agent schema name> [--tenant <id>] [--publish]");
    process.exit(1);
}
const statePath = join(root, ".deploy", "azure.local.json");
const state = existsSync(statePath) ? JSON.parse(readFileSync(statePath, "utf8").replace(/^﻿/, "")) : {};
const apiUrl = (a["api-url"] ?? state.url ?? "").replace(/\/$/, "");
const apiKey = a["api-key"] ?? state.functionKey;
if (!apiUrl || !apiKey) throw new Error("Front Door API URL/key missing: deploy the API first or pass --api-url and --api-key");

const { call, list } = client(a.url, a.tenant);
const bot = (await list(`bots?$select=botid,schemaname,name&$filter=schemaname eq '${a.bot}'`))[0];
if (!bot) throw new Error(`Agent not found: ${a.bot}`);
console.log(`Agent: ${bot.name} (${bot.schemaname})`);

const fill = (yaml) => yaml.replaceAll("__BOT__", bot.schemaname).replaceAll("__AFD_URL__", apiUrl).replaceAll("__AFD_KEY__", apiKey);
const readTopic = (file) => fill(readFileSync(join(root, "copilot-studio", "topics", file), "utf8"));

async function upsert(schemaname, name, componenttype, data) {
    const existing = (await list(`botcomponents?$select=botcomponentid,data&$filter=schemaname eq '${schemaname}'`))[0];
    if (existing) {
        if (existing.data !== data) {
            await call("PATCH", `botcomponents(${existing.botcomponentid})`, { data, name });
            console.log(`  updated ${name}`);
        }
        return existing.data;
    }
    await call("POST", "botcomponents", { name, schemaname, componenttype, data, "parentbotid@odata.bind": `/bots(${bot.botid})` }, { "MSCRM.SolutionUniqueName": "AgentFrontDoor" });
    console.log(`  created ${name}`);
    return undefined;
}

// 1. Global variables (component type 12). Records created through the API don't get them automatically,
//    and a topic that uses an undeclared global fails at runtime. afd_DeclaredAgent and afd_Mandate can be
//    set from outside: they arrive as Dynamics 365 context variables from the chat's customContext.
const GLOBALS = [
    ["afd_DeclaredAgent", true], ["afd_Mandate", true], ["afd_CallerClass", false], ["afd_MandateSummary", false],
    ["afd_EscalationReason", false], ["afd_Intent", false],
];
for (const [name, external] of GLOBALS) {
    await upsert(`${bot.schemaname}.GlobalVariableComponent.${name}`, name, 12,
        "kind: Variable\n" + `name: ${name}\n` + "scope: Conversation\n" +
        `isExternalInitializationAllowed: ${external}\n` + "isOutputToExternalCallers: false\n" + "initializationTimeoutInMilliseconds: 0\n");
}

// 2. Shared topics.
await upsert(`${bot.schemaname}.topic.AFDAct`, "AFD - Act", 9, readTopic("01-afd-act.yaml"));
await upsert(`${bot.schemaname}.topic.AFDHandoff`, "AFD - Hand off", 9, readTopic("02-afd-handoff.yaml"));

// 3. Intent topics: thin entry points that set the intent hint and call AFD - Act.
const intents = JSON.parse(readFileSync(join(root, "copilot-studio", "intents.json"), "utf8"));
for (const i of intents) {
    const yaml =
        "kind: AdaptiveDialog\n" +
        "beginDialog:\n" +
        "  kind: OnRecognizedIntent\n" +
        "  id: main\n" +
        "  intent:\n" +
        `    displayName: ${i.name}\n` +
        "    triggerQueries:\n" +
        i.triggers.map((t) => `      - ${JSON.stringify(t)}\n`).join("") +
        "\n" +
        "  actions:\n" +
        "    - kind: SetVariable\n" +
        "      id: afdSetIntent\n" +
        "      variable: Global.afd_Intent\n" +
        `      value: =${JSON.stringify(i.intent)}\n` +
        "\n" +
        "    - kind: BeginDialog\n" +
        "      id: afdGoAct\n" +
        `      dialog: ${bot.schemaname}.topic.AFDAct\n`;
    await upsert(`${bot.schemaname}.topic.${i.schema}`, i.name, 9, yaml);
}

// 4. System topics: Conversation Start (classify), Fallback (send anything else to the API), Escalate (hand off).
const backupDir = join(root, ".deploy", "topic-backups");
mkdirSync(backupDir, { recursive: true });
async function replaceSystem(suffix, data) {
    const existing = (await list(`botcomponents?$select=botcomponentid,data&$filter=schemaname eq '${bot.schemaname}.topic.${suffix}'`))[0];
    if (!existing) throw new Error(`System topic not found: ${suffix}`);
    if (existing.data === data) return;
    const backup = join(backupDir, `${suffix}.yaml`);
    if (!existsSync(backup)) writeFileSync(backup, existing.data);
    await call("PATCH", `botcomponents(${existing.botcomponentid})`, { data });
    console.log(`  replaced system topic ${suffix} (original in .deploy/topic-backups)`);
    return existing.data;
}

await replaceSystem("ConversationStart", readTopic("00-conversation-start.yaml"));

await replaceSystem("Fallback",
    "kind: AdaptiveDialog\n" +
    "beginDialog:\n" +
    "  kind: OnUnknownIntent\n" +
    "  id: main\n" +
    "  priority: -1\n" +
    "  actions:\n" +
    "    - kind: SetVariable\n" +
    "      id: afdAutoIntent\n" +
    "      variable: Global.afd_Intent\n" +
    "      value: =\"auto\"\n" +
    "\n" +
    "    - kind: BeginDialog\n" +
    "      id: afdFallbackAct\n" +
    `      dialog: ${bot.schemaname}.topic.AFDAct\n`);

// Classic orchestration asks "did you mean..." when several topics score close, which an AI caller cannot
// answer well. Take the best match instead: the API still lets an explicit REQUEST= field win over the
// topic's intent hint, so a near-miss here cannot change what an agent asked for.
await replaceSystem("MultipleTopicsMatched",
    "kind: AdaptiveDialog\n" +
    "beginDialog:\n" +
    "  kind: OnSelectIntent\n" +
    "  id: main\n" +
    "  triggerBehavior: Always\n" +
    "  actions:\n" +
    "    - kind: SetVariable\n" +
    "      id: afdTakeBestMatch\n" +
    "      variable: System.Recognizer.SelectedIntent\n" +
    "      value: =First(System.Recognizer.IntentOptions)\n");

const escalate = (await list(`botcomponents?$select=data&$filter=schemaname eq '${bot.schemaname}.topic.Escalate'`))[0];
const original = existsSync(join(backupDir, "Escalate.yaml")) ? readFileSync(join(backupDir, "Escalate.yaml"), "utf8") : escalate.data;
await replaceSystem("Escalate",
    original.substring(0, original.indexOf("\n  actions:")) + "\n  actions:\n" +
    "    - kind: SetVariable\n" +
    "      id: afdAskedForHuman\n" +
    "      variable: Global.afd_EscalationReason\n" +
    "      value: =\"customer_request\"\n" +
    "\n" +
    "    - kind: SendActivity\n" +
    "      id: afdConnecting\n" +
    "      activity: I'm connecting you with a colleague now.\n" +
    "\n" +
    "    - kind: BeginDialog\n" +
    "      id: afdEscalateHandoff\n" +
    `      dialog: ${bot.schemaname}.topic.AFDHandoff\n`);

// The Front Door answers from its topics and the API only: classic orchestration, no general model knowledge,
// no web search. With generative orchestration the planner adds its own reply after a policy decision, in
// words the policy never approved. Unrecognised messages still reach the API through the Fallback topic.
const { configuration } = await call("GET", `bots(${bot.botid})?$select=configuration`);
const config = JSON.parse(configuration);
if (config.settings?.GenerativeActionsEnabled !== false || config.aISettings?.useModelKnowledge !== false || config.recognizer) {
    config.settings = { ...config.settings, GenerativeActionsEnabled: false };
    config.aISettings = { ...config.aISettings, useModelKnowledge: false };
    delete config.recognizer;
    await call("PATCH", `bots(${bot.botid})`, { configuration: JSON.stringify(config) });
    console.log("  classic orchestration, general knowledge off");
}
const gpt = (await list(`botcomponents?$select=botcomponentid,data&$filter=schemaname eq '${bot.schemaname}.gpt.default'`))[0];
if (gpt && !/webBrowsing:\s*false/.test(gpt.data)) {
    const data = /webBrowsing:/.test(gpt.data)
        ? gpt.data.replace(/webBrowsing:\s*\w+/, "webBrowsing: false")
        : gpt.data.replace(/gptCapabilities:[^\n]*\n/, (m) => `${m}  webBrowsing: false\n`);
    await call("PATCH", `botcomponents(${gpt.botcomponentid})`, { data });
    console.log("  turned off web search");
}

if (a.publish) {
    await call("POST", `bots(${bot.botid})/Microsoft.Dynamics.CRM.PvaPublish`, {});
    console.log("Published the agent.");
} else {
    console.log("Done. Publish the agent (or re-run with --publish).");
}
