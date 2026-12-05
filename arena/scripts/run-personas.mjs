// Runs the Arena personas against the real Contact Center, unattended, and keeps the evidence.
//
//   AZURE_CONFIG_DIR=<sandbox az profile> node arena/scripts/run-personas.mjs --tenant <id> [options]
//
//   --rounds N        how many times to run each persona (default 1)
//   --personas a,b    which personas, in order (default: all)
//   --out DIR         where to write the evidence (default: evidence/)
//   --video           record the browser as a video (the demo recording), with on-screen captions
//   --headed          show the browser window
//   --no-reset        don't reset the demo data between rounds
//
// The Arena dev server must be running (npm --prefix arena run dev). Each run clicks a persona, approves a
// step-up on "Maya's phone" when the script waits for one, then reads the transcript and asks Dataverse which
// queue the conversation ended up in. After each round the Front Door ledger is saved and the demo data is
// reset (refund balances and rate limits would otherwise carry over). The last step prints the scorecard over
// all rounds and writes evidence/summary.md.
import { chromium } from "playwright-core";
import { mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { resolve, dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";
import { args, client } from "../../scripts/lib/dataverse.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const readJson = (f) => JSON.parse(readFileSync(resolve(root, ".deploy", f), "utf8").replace(/^﻿/, ""));
const cc = readJson("contactcenter.local.json");
const az = readJson("azure.local.json");
const opts = args();
if (!opts.tenant) throw new Error("Pass --tenant <sandbox tenant id> (and set AZURE_CONFIG_DIR to the sandbox az profile).");
const rounds = Number(opts.rounds ?? 1);
const ALL = ["maya", "pip", "pip-narrow", "errand", "ghost", "nag", "replay"];
const personas = opts.personas ? String(opts.personas).split(",") : ALL;
const out = resolve(root, opts.out ?? "evidence");
mkdirSync(join(out, "runs"), { recursive: true });
const { list } = client(cc.orgUrl, opts.tenant);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const queueNames = Object.fromEntries((await list("queues?$select=queueid,name&$filter=startswith(name,'AFD')")).map((q) => [q.queueid, q.name]));

/** The last work item created on the AFD workstream since `since`, with its queue and caller class. */
async function routedTo(since) {
    const items = await list(`msdyn_ocliveworkitems?$select=activityid,createdon,_msdyn_cdsqueueid_value&$orderby=createdon desc&$top=1` +
        `&$filter=_msdyn_liveworkstreamid_value eq ${cc.workstreamId} and createdon ge ${since}`);
    if (!items.length) return { queue: "(none)", callerClass: "" };
    const ctx = await list(`msdyn_ocliveworkitemcontextitems?$select=msdyn_value&$filter=_msdyn_ocliveworkitemid_value eq ${items[0].activityid} and msdyn_name eq 'afd_CallerClass'`);
    return { queue: queueNames[items[0]._msdyn_cdsqueueid_value] ?? items[0]._msdyn_cdsqueueid_value, callerClass: ctx[0]?.msdyn_value ?? "" };
}

async function ledgerSince(since) {
    const res = await fetch(`${az.url}/api/ledger?since=${encodeURIComponent(since)}&limit=2000`, { headers: { "x-functions-key": az.functionKey } });
    if (!res.ok) throw new Error(`ledger: ${res.status}`);
    return (await res.json()).entries;
}

function resetDemo() {
    const r = spawnSync(process.execPath, [join(root, "scripts", "reset-demo.mjs"), "--tenant", opts.tenant], { encoding: "utf8" });
    if (r.status !== 0) throw new Error(`reset-demo failed: ${r.stderr || r.stdout}`);
}

const CAPTIONS = {
    maya: "A person checks an order, then asks for a colleague",
    pip: "An AI assistant with Maya's signed mandate: refunds up to 100, step-up above that",
    "pip-narrow": "Same assistant, but Maya only granted orders.read",
    errand: "An honest assistant with no mandate: read-only guest",
    ghost: "An undeclared bot firing high-risk requests",
    nag: "A verified assistant polling 'where is it now?'",
    replay: "A bot replaying a mandate already used elsewhere",
};

async function caption(page, text, sub = "") {
    await page.evaluate(([t, s]) => {
        let el = document.getElementById("afd-caption");
        if (!el) {
            el = document.createElement("div");
            el.id = "afd-caption";
            el.style.cssText = "position:fixed;left:50%;bottom:18px;transform:translateX(-50%);z-index:99;background:#1b1f24;color:#fff;" +
                "padding:10px 18px;border-radius:10px;font:600 18px 'Segoe UI',sans-serif;box-shadow:0 4px 18px rgba(0,0,0,.25);max-width:80%;text-align:center";
            document.body.appendChild(el);
        }
        el.innerHTML = t ? `${t}${s ? `<div style="font-weight:400;font-size:15px;opacity:.85;margin-top:2px">${s}</div>` : ""}` : "";
        el.style.display = t ? "block" : "none";
    }, [text, sub]);
}

async function runPersona(page, id, video) {
    const started = new Date(Date.now() - 5000).toISOString();
    if (video) await caption(page, CAPTIONS[id] ?? id);
    await page.click(`.persona button[data-id="${id}"]`);
    await page.waitForTimeout(1500);
    const t0 = Date.now();
    let approved = false;
    let text = "";
    while (Date.now() - t0 < 300_000) {
        text = await page.locator("#transcript").innerText();
        if (/Script finished|\nError:/.test(text)) break;
        if (!approved && /Waiting for Maya to approve SU-\d{4}/.test(text)) {
            if (video) await caption(page, "Step-up: the customer approves on her phone", "The agent can't approve its own refund over the mandate limit");
            await page.waitForTimeout(video ? 2500 : 500);
            await page.frameLocator("#phone").locator("button.ok").first().click({ timeout: 30_000 });
            approved = true;
            if (video) await caption(page, CAPTIONS[id] ?? id);
        }
        await page.waitForTimeout(1000);
    }
    // Give unified routing a moment to place an escalated conversation.
    await page.waitForTimeout(12_000);
    text = await page.locator("#transcript").innerText();
    const routed = await routedTo(started);
    if (video) {
        await caption(page, `Routed to: ${routed.queue}`, `afd_CallerClass = ${routed.callerClass || "(not set)"}`);
        await page.waitForTimeout(5000);
    }
    await page.click("#end-chat").catch(() => {});
    await page.waitForTimeout(3000);
    const agentReplies = (text.match(/^Copilot$/gm) ?? []).length;
    return { id, started, ...routed, approved, agentReplies, error: /\nError:/.test(text) ? text.split("\nError:")[1].split("\n")[0].trim() : "", transcript: text };
}

const browser = await chromium.launch({ headless: !opts.headed });
const context = await browser.newContext({
    viewport: { width: 1600, height: 900 },
    ...(opts.video ? { recordVideo: { dir: join(out, "video"), size: { width: 1600, height: 900 } } } : {}),
});
const page = await context.newPage();
await page.goto("http://localhost:5173/");
await page.waitForSelector(".persona button");

const results = [];
const ledger = [];
for (let r = 1; r <= rounds; r++) {
    const roundStart = new Date(Date.now() - 60_000).toISOString();
    for (const id of personas) {
        const res = await runPersona(page, id, !!opts.video);
        res.round = r;
        results.push(res);
        writeFileSync(join(out, "runs", `r${r}-${id}.txt`), res.transcript);
        console.log(`round ${r}  ${id.padEnd(11)} class=${(res.callerClass || "-").padEnd(15)} queue=${res.queue}${res.error ? `  ERROR ${res.error}` : ""}`);
    }
    const entries = await ledgerSince(roundStart);
    ledger.push(...entries);
    writeFileSync(join(out, `ledger-r${r}.json`), JSON.stringify(entries, null, 1));
    if (!opts["no-reset"] && r < rounds) resetDemo();
}
if (opts.video) await caption(page, "");
await context.close();
await browser.close();

// Scorecard over every round, computed by the same code the API serves.
const { scorecard } = await import(pathToFileURL(join(root, "api", "src", "core", "scorecard.ts")).href);
const card = scorecard(ledger, results[0]?.started ?? "");
writeFileSync(join(out, "scorecard.json"), JSON.stringify(card, null, 2));
writeFileSync(join(out, "runs.json"), JSON.stringify(results.map(({ transcript, ...r }) => r), null, 2));

const byPersona = personas.map((id) => {
    const rs = results.filter((x) => x.id === id);
    const queues = [...new Set(rs.map((x) => x.queue))].join(" / ");
    const classes = [...new Set(rs.map((x) => x.callerClass || "-"))].join(" / ");
    const replies = (rs.reduce((n, x) => n + x.agentReplies, 0) / rs.length).toFixed(1);
    const withPerson = rs.filter((x) => x.queue !== "(none)" && x.queue !== "AFD - Front Door agent").length;
    return `| ${id} | ${rs.length} | ${classes} | ${queues} | ${withPerson} | ${rs.filter((x) => x.error).length} | ${replies} |`;
});
const summary = `# Evidence run (${new Date().toISOString().slice(0, 16)}Z)

${rounds} round(s) of ${personas.length} persona(s) through the real Dynamics 365 Contact Center chat, the Copilot Studio agent and the Front Door API.

| Persona | Runs | Final caller class | Final queue | Ended with a person | Errors | Agent replies per run |
|---|---|---|---|---|---|---|
${byPersona.join("\n")}

## Front Door scorecard (all rounds)

From the Front Door ledger: what the policy decided. "Resolved without a person" means an account action was
allowed and the Front Door never handed off; a caller who then asked for a person anyway shows in the
"Ended with a person" column above.

| Class | Conversations | Actions | Allowed | Step-ups | Denied | Handed off | Resolved without a person |
|---|---|---|---|---|---|---|---|
${card.classes.map((c) => `| ${c.callerClass} | ${c.conversations} | ${c.actions} | ${c.allowed} | ${c.steppedUp} | ${c.denied} | ${c.handedOff} | ${c.resolvedWithoutHuman} |`).join("\n")}

- High-risk actions blocked for non-human callers: ${card.highRiskBlocked}
- Step-ups: ${card.stepUps.requested} requested, ${card.stepUps.approved} approved, ${card.stepUps.declined} declined
- Top deny reasons: ${card.topDenyReasons.map((d) => `${d.reason} (${d.count})`).join(", ")}
`;
writeFileSync(join(out, "summary.md"), summary);
console.log("\n" + summary);
