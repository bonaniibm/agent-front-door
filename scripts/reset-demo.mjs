#!/usr/bin/env node
/**
 * Puts the demo back to a clean start: deletes every ledger and state row (sessions, mandate bindings,
 * step-ups) and rewrites the seed rows (orders back to their original status and refunded = 0).
 * Intent policies and operators are reseeded too, so edits made during a demo are undone.
 *
 *   node scripts/reset-demo.mjs [--url https://<org>.crm.dynamics.com] [--tenant <id>]
 *
 * --url defaults to orgUrl in .deploy/contactcenter.local.json.
 * The Front Door API caches policies and operators for 30 seconds; wait that long before the next run.
 */
import { readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { args, client } from "./lib/dataverse.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const a = args();
const ccPath = join(root, ".deploy", "contactcenter.local.json");
const cc = existsSync(ccPath) ? JSON.parse(readFileSync(ccPath, "utf8")) : {};
const url = a.url ?? cc.orgUrl;
if (!url) {
    console.error("Usage: node scripts/reset-demo.mjs --url https://<org>.crm.dynamics.com [--tenant <id>]");
    process.exit(1);
}
const { call, list } = client(url, a.tenant);

async function clear(set, id) {
    let n = 0;
    for (;;) {
        const rows = await list(`${set}?$select=${id}&$top=250`);
        if (rows.length === 0) break;
        for (const r of rows) { await call("DELETE", `${set}(${r[id]})`); n++; }
    }
    console.log(`  deleted ${n} row(s) from ${set}`);
}

await clear("afd_ledgers", "afd_ledgerid");
await clear("afd_states", "afd_stateid");

const setupArgs = [join(root, "scripts", "setup-dataverse.mjs"), "--url", url, "--reseed"];
if (a.tenant) setupArgs.push("--tenant", a.tenant);
const r = spawnSync(process.execPath, setupArgs, { stdio: "inherit" });
if (r.status !== 0) process.exit(r.status ?? 1);
console.log("Demo reset.");
