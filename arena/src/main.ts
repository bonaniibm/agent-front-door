import { OmnichannelChatSDK, isCustomerMessage, isSystemMessage } from "@microsoft/omnichannel-chat-sdk";
import { PERSONAS, type MandateRequest, type Persona, type RunContext } from "./personas.ts";
import "./style.css";

declare const __AFD_CONFIG__: { afdUrl: string; afdKey: string; orgId: string; orgUrl: string; widgetId: string };
const cfg = __AFD_CONFIG__;

type Message = { id: string; content: string; sender: { displayName: string }; tags?: string[]; role?: string };

const $ = <T extends HTMLElement>(sel: string) => document.querySelector(sel) as T;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

// ------------------------------------------------------------------ layout

function renderShell() {
    const missing = Object.entries(cfg).filter(([, v]) => !v).map(([k]) => k);
    $("#app").innerHTML = `
      <header>
        <h1>Assistant Arena</h1>
        <p>People and AI assistants contact <b>Contoso Support</b> (Dynamics 365 Contact Center) through the Agent Front Door.</p>
        ${missing.length ? `<p class="warn">Missing settings: ${missing.join(", ")}. Run the deploy scripts or set VITE_* variables.</p>` : ""}
      </header>
      <main>
        <section class="personas">
          <h2>Callers</h2>
          <ul>${PERSONAS.map((p) => `
            <li class="persona ${p.kind}">
              <button data-id="${p.id}">${esc(p.name)}</button>
              <span class="kind">${p.kind}</span>
              <p>${esc(p.blurb)}</p>
              <p class="expect">Expect: ${esc(p.expect)}</p>
            </li>`).join("")}
          </ul>
        </section>
        <section class="chat">
          <h2 id="chat-title">Conversation</h2>
          <div id="context" class="context"></div>
          <ol id="transcript"></ol>
          <div class="manual">
            <input id="manual-text" placeholder="Type as this caller (optional)…" disabled />
            <button id="manual-send" disabled>Send</button>
            <button id="end-chat" disabled>End chat</button>
          </div>
        </section>
        <section class="side">
          <h2>Maya's phone</h2>
          <iframe id="phone" title="Customer phone: approve step-ups"
            src="${cfg.afdUrl}/api/phone?customerId=C-1042&passcode=4242"></iframe>
          <h2>Front Door ledger <small>(this session)</small></h2>
          <table id="ledger"><thead><tr><th>Time</th><th>Class</th><th>Intent</th><th>Decision</th><th>Why</th></tr></thead><tbody></tbody></table>
        </section>
      </main>`;
    document.querySelectorAll<HTMLButtonElement>(".persona button").forEach((b) =>
        b.addEventListener("click", () => run(PERSONAS.find((p) => p.id === b.dataset.id)!)));
    $("#manual-send").addEventListener("click", () => manualSend());
    $("#manual-text").addEventListener("keydown", (e) => { if ((e as KeyboardEvent).key === "Enter") manualSend(); });
    $("#end-chat").addEventListener("click", () => endCurrent());
}

function line(who: "me" | "them" | "system", name: string, text: string) {
    const li = document.createElement("li");
    li.className = who;
    li.innerHTML = `<span class="who">${esc(name)}</span><span class="text">${esc(text)}</span>`;
    $("#transcript").appendChild(li);
    li.scrollIntoView({ block: "end" });
}

// ------------------------------------------------------------------ Front Door API (mandates, step-ups, ledger)

async function getMandate(m: MandateRequest): Promise<string> {
    const res = await fetch(`${cfg.afdUrl}/api/consent`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...m, ttlSeconds: 3600 }),
    });
    if (!res.ok) throw new Error(`Mandate request failed: ${res.status} ${await res.text()}`);
    return (await res.json()).token;
}

async function stepUpPending(code: string): Promise<boolean> {
    const res = await fetch(`${cfg.afdUrl}/api/stepups?customerId=C-1042&passcode=4242`);
    const { pending } = await res.json();
    return (pending as { code: string }[]).some((s) => s.code === code);
}

const sessionStart = new Date(Date.now() - 60_000).toISOString();
async function refreshLedger() {
    if (!cfg.afdKey) return;
    try {
        const res = await fetch(`${cfg.afdUrl}/api/ledger?since=${encodeURIComponent(sessionStart)}&limit=40`, {
            headers: { "x-functions-key": cfg.afdKey },
        });
        const { entries } = await res.json();
        $("#ledger tbody").innerHTML = (entries as Record<string, any>[]).map((e) => `
          <tr class="${e.decision}">
            <td>${new Date(e.at).toLocaleTimeString()}</td>
            <td>${esc(e.callerClass)}</td>
            <td>${esc(e.event === "act" ? e.intent : e.event)}</td>
            <td>${esc(e.decision || "")}</td>
            <td>${esc((e.reasons ?? []).join(", "))}</td>
          </tr>`).join("");
    } catch { /* the panel is best-effort */ }
}

// ------------------------------------------------------------------ chat engine

let sdk: OmnichannelChatSDK | undefined;
let inbox: Message[] = [];
let busy = false;

async function startChat(persona: Persona, mandate: string): Promise<OmnichannelChatSDK> {
    const chat = new OmnichannelChatSDK({ orgId: cfg.orgId, orgUrl: cfg.orgUrl, widgetId: cfg.widgetId });
    await chat.initialize();
    // Dynamics 365 context variables (names are case-sensitive). Copilot Studio reads them as Global.afd_*.
    const customContext: Record<string, { value: string; isDisplayable: boolean }> = {};
    if (persona.declaredAgent) customContext.afd_DeclaredAgent = { value: persona.declaredAgent, isDisplayable: true };
    if (mandate) customContext.afd_Mandate = { value: mandate, isDisplayable: false };
    // Routing check only: ?callerClass=agent_guest presets the class, so the route-to-queue rules match at once
    // and the chat goes straight to that queue, skipping the Front Door agent. Never used by the personas.
    const preset = new URLSearchParams(location.search).get("callerClass");
    if (preset) customContext.afd_CallerClass = { value: preset, isDisplayable: false };
    await chat.startChat({ customContext });
    return chat;
}

/** Wait for the bot (or a representative) to answer, then for a short quiet spell so multi-part replies arrive. */
async function nextReply(timeoutMs = 30_000): Promise<Message[]> {
    const start = Date.now();
    while (inbox.length === 0 && Date.now() - start < timeoutMs) await sleep(250);
    let count = -1;
    while (count !== inbox.length) { count = inbox.length; await sleep(1500); }
    const got = inbox;
    inbox = [];
    return got;
}

async function say(text: string) {
    line("me", currentName, text);
    await sdk!.sendMessage({ content: text });
}

let currentName = "";
async function run(persona: Persona) {
    if (busy) return;
    busy = true;
    document.querySelectorAll<HTMLButtonElement>(".persona button").forEach((b) => (b.disabled = true));
    await endCurrent();
    $("#transcript").innerHTML = "";
    $("#chat-title").textContent = persona.name;
    currentName = persona.name;
    const ctx: RunContext = { stepUpCode: "" };
    try {
        let mandate = "";
        if (persona.mandate) {
            mandate = await getMandate(persona.mandate);
            line("system", "Arena", `Mandate issued by the customer: ${persona.mandate.scopes.join(" ")}` +
                (persona.mandate.maxAmount ? `, limit ${persona.mandate.maxAmount}` : ""));
        }
        if (persona.replayMandate) {
            line("system", "Arena", "Using the mandate once in another chat first…");
            const first = await startChat(persona, mandate);
            await first.onNewMessage(() => {});
            await sleep(8000);
            await first.endChat().catch(() => {});
            line("system", "Arena", "…now presenting the same mandate again.");
        }
        $("#context").textContent = persona.declaredAgent || mandate
            ? `customContext: afd_DeclaredAgent=${persona.declaredAgent ?? "(none)"}, afd_Mandate=${mandate ? mandate.slice(0, 24) + "…" : "(none)"}`
            : "customContext: (none, an ordinary chat)";

        sdk = await startChat(persona, mandate);
        inbox = [];
        await sdk.onNewMessage((m: Message) => {
            if (isCustomerMessage(m as never)) return;
            const system = isSystemMessage(m as never);
            line(system ? "system" : "them", system ? "System" : m.sender?.displayName || "Contoso", m.content);
            if (!system) inbox.push(m);
            const code = /STEP_UP_REQUIRED (SU-\d{4})/.exec(m.content);
            if (code) ctx.stepUpCode = code[1];
        });
        setManual(true);
        await nextReply(); // greeting

        for (const step of persona.steps) {
            if ("awaitApproval" in step) {
                if (!ctx.stepUpCode) continue;
                line("system", "Arena", `Waiting for Maya to approve ${ctx.stepUpCode} on her phone (right)…`);
                const deadline = Date.now() + 120_000;
                while (Date.now() < deadline && (await stepUpPending(ctx.stepUpCode))) await sleep(2000);
                continue;
            }
            await sleep(step.pauseMs);
            await say(typeof step.say === "function" ? step.say(ctx) : step.say);
            await nextReply();
            await refreshLedger();
        }
        line("system", "Arena", "Script finished. Type to continue, or end the chat.");
    } catch (e) {
        line("system", "Arena", `Error: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
        busy = false;
        document.querySelectorAll<HTMLButtonElement>(".persona button").forEach((b) => (b.disabled = false));
        await refreshLedger();
    }
}

async function manualSend() {
    const input = $<HTMLInputElement>("#manual-text");
    if (!sdk || !input.value.trim()) return;
    await say(input.value.trim());
    input.value = "";
}

function setManual(on: boolean) {
    $<HTMLInputElement>("#manual-text").disabled = !on;
    $<HTMLButtonElement>("#manual-send").disabled = !on;
    $<HTMLButtonElement>("#end-chat").disabled = !on;
}

async function endCurrent() {
    if (!sdk) return;
    const s = sdk;
    sdk = undefined;
    setManual(false);
    await s.endChat().catch(() => {});
    line("system", "Arena", "Chat ended.");
}

renderShell();
refreshLedger();
setInterval(refreshLedger, 5000);
window.addEventListener("beforeunload", () => { sdk?.endChat().catch(() => {}); });
