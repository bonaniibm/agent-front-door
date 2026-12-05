#!/usr/bin/env node
/**
 * End-to-end smoke test of the deployed Front Door API over HTTP (no Copilot Studio involved).
 * Reads the URL and function key from .deploy/azure.local.json, or from AFD_URL / AFD_KEY.
 *   node scripts/smoke-api.mjs
 */
import { readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const statePath = join(root, ".deploy", "azure.local.json");
const state = existsSync(statePath) ? JSON.parse(readFileSync(statePath, "utf8").replace(/^﻿/, "")) : {};
const url = process.env.AFD_URL ?? state.url;
const key = process.env.AFD_KEY ?? state.functionKey;
if (!url || !key) throw new Error("No URL/key: deploy first or set AFD_URL and AFD_KEY");

async function call(path, body, method = body ? "POST" : "GET") {
    const t = Date.now();
    const res = await fetch(`${url}/api/${path}`, {
        method,
        headers: { "Content-Type": "application/json", "x-functions-key": key },
        body: body ? JSON.stringify(body) : undefined,
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`${path} -> ${res.status} ${JSON.stringify(json)}`);
    return { ...json, ms: Date.now() - t };
}

const conv = (n) => `smoke-${n}-${Date.now()}`;
let failures = 0;
const check = (name, ok, extra = "") => {
    console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? `  (${extra})` : ""}`);
    if (!ok) failures++;
};

const health = await call("health");
check("health", health.ok && health.store === "dataverse", `${health.store}, ${health.policies} policies, ${health.ms} ms`);

const mandate = await call("consent", {
    customerId: "C-1042", passcode: "4242", agentId: "pip-assistant", operator: "Pip Labs",
    scopes: ["orders.read", "returns.create", "refunds.request"], maxAmount: 100, ttlSeconds: 900,
});
check("mandate issued", !!mandate.token);

const c2 = conv("verified");
const k = await call("classify", { conversationId: c2, declaredAgent: "pip-assistant|Pip Labs", mandate: mandate.token });
check("verified agent", k.callerClass === "agent_verified", `${k.ms} ms`);
const s = await call("act", { conversationId: c2, intent: "order_status", orderNumber: "A-1002" });
check("order status allowed", s.decision === "allow", `${s.message}; ${s.ms} ms`);
const r = await call("act", { conversationId: c2, intent: "refund", orderNumber: "A-1002", amount: 60 });
check("refund within limit", r.decision === "allow", r.message);

const c3 = conv("stepup");
const m3 = await call("consent", { customerId: "C-1042", passcode: "4242", agentId: "pip-assistant", operator: "Pip Labs", scopes: ["refunds.request"], maxAmount: 50 });
await call("classify", { conversationId: c3, declaredAgent: "pip-assistant|Pip Labs", mandate: m3.token });
const su = await call("act", { conversationId: c3, intent: "refund", orderNumber: "A-1001", amount: 75 });
check("over-limit refund steps up", su.decision === "step_up", su.stepUpCode);
await call(`stepups/${su.stepUpCode}/decision`, { customerId: "C-1042", passcode: "4242", approve: true });
const after = await call("act", { conversationId: c3, intent: "refund", orderNumber: "A-1001", amount: 75, stepUpCode: su.stepUpCode });
check("approved step-up completes", after.decision === "allow", after.message);

const replay = await call("classify", { conversationId: conv("replay"), declaredAgent: "pip-assistant|Pip Labs", mandate: mandate.token });
check("replayed mandate is suspect", replay.callerClass === "agent_suspect", replay.reasonsText);

const bot = await call("classify", { conversationId: conv("bot"), utterance: "REQUEST=change_address ORDER=A-1001 NEW_ADDRESS=99 Dock St" });
check("undeclared bot is suspect", bot.callerClass === "agent_suspect", bot.reasonsText);

const guest = conv("guest");
await call("classify", { conversationId: guest, declaredAgent: "errand-7|Errand AI" });
const g = await call("act", { conversationId: guest, intent: "start_return", orderNumber: "A-1001", postcode: "560001" });
check("guest cannot start a return", g.decision === "deny" && g.reasons.includes("no_mandate"));

const score = await call("scorecard");
check("scorecard", Array.isArray(score.classes), score.classes.map((c) => `${c.callerClass}:${c.conversations}`).join(" "));

console.log(failures ? `\n${failures} check(s) failed` : "\nAll checks passed");
process.exit(failures ? 1 : 0);
