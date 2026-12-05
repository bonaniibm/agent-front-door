import { app as functions, type HttpRequest, type HttpResponseInit } from "@azure/functions";
import { app } from "../app.ts";
import { FrontDoorError, type ActInput, type ClassifyInput } from "../core/frontdoor.ts";
import { jwks } from "../core/mandate.ts";
import { scorecard } from "../core/scorecard.ts";
import { consentPage, phonePage } from "../pages.ts";

type Handler = (req: HttpRequest) => Promise<HttpResponseInit>;

const json = (status: number, body: unknown): HttpResponseInit => ({
    status,
    jsonBody: body,
    headers: { "Cache-Control": "no-store" },
});
const html = (body: string): HttpResponseInit => ({
    status: 200,
    body,
    headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" },
});

function safe(handler: Handler): Handler {
    return async (req) => {
        try {
            return await handler(req);
        } catch (e) {
            if (e instanceof FrontDoorError) return json(e.status, { error: e.message });
            console.error(e);
            return json(500, { error: "Front Door error", detail: e instanceof Error ? e.message : String(e) });
        }
    };
}

async function body<T>(req: HttpRequest): Promise<T> {
    try {
        return (await req.json()) as T;
    } catch {
        throw new FrontDoorError(400, "Body must be JSON");
    }
}

const str = (v: unknown) => (v === undefined || v === null ? "" : String(v));
const numOrNull = (v: unknown) => (v === undefined || v === null || v === "" || Number.isNaN(Number(v)) ? null : Number(v));

// ---------------------------------------------------------------- bot-facing (function key)

functions.http("classify", {
    methods: ["POST"],
    authLevel: "function",
    route: "classify",
    handler: safe(async (req) => {
        const b = await body<Record<string, unknown>>(req);
        const input: ClassifyInput = {
            conversationId: str(b.conversationId),
            declaredAgent: str(b.declaredAgent),
            mandate: str(b.mandate),
            utterance: str(b.utterance),
            disclosure: str(b.disclosure),
        };
        const r = await (await app()).fd.classify(input);
        // Flat strings too: easier to use from Copilot Studio.
        return json(200, { ...r, reasonsText: r.reasons.join(", "), scopesText: r.scopes.join(" "), isAgent: r.callerClass !== "human" });
    }),
});

functions.http("act", {
    methods: ["POST"],
    authLevel: "function",
    route: "act",
    handler: safe(async (req) => {
        const b = await body<Record<string, unknown>>(req);
        const input: ActInput = {
            conversationId: str(b.conversationId),
            intent: str(b.intent),
            orderNumber: str(b.orderNumber),
            postcode: str(b.postcode),
            amount: numOrNull(b.amount),
            newAddress: str(b.newAddress),
            utterance: str(b.utterance),
            stepUpCode: str(b.stepUpCode),
        };
        const r = await (await app()).fd.act(input);
        return json(200, { ...r, reasonsText: r.reasons.join(", "), resultText: Object.entries(r.result).map(([k, v]) => `${k}=${v}`).join("; ") });
    }),
});

functions.http("ledger", {
    methods: ["GET"],
    authLevel: "function",
    route: "ledger",
    handler: safe(async (req) => {
        const since = req.query.get("since") ?? new Date(Date.now() - 24 * 3600_000).toISOString();
        const limit = Number(req.query.get("limit") ?? 200);
        return json(200, { entries: await (await app()).store.ledger(since, limit) });
    }),
});

functions.http("scorecard", {
    methods: ["GET"],
    authLevel: "function",
    route: "scorecard",
    handler: safe(async (req) => {
        const since = req.query.get("since") ?? new Date(Date.now() - 7 * 24 * 3600_000).toISOString();
        const entries = await (await app()).store.ledger(since, 5000);
        return json(200, scorecard(entries, since));
    }),
});

// ---------------------------------------------------------------- customer-facing demo pages (passcode stands in for sign-in)

functions.http("consent", {
    methods: ["GET", "POST"],
    authLevel: "anonymous",
    route: "consent",
    handler: safe(async (req) => {
        if (req.method === "GET") return html(consentPage());
        const b = await body<Record<string, unknown>>(req);
        const scopes = Array.isArray(b.scopes) ? b.scopes.map(String) : str(b.scopes).split(/[\s,]+/).filter(Boolean);
        const r = await (await app()).fd.issue({
            customerId: str(b.customerId), passcode: str(b.passcode), agentId: str(b.agentId), operator: str(b.operator),
            scopes, maxAmount: numOrNull(b.maxAmount), ttlSeconds: numOrNull(b.ttlSeconds) ?? 3600,
        });
        return json(200, r);
    }),
});

functions.http("phone", {
    methods: ["GET"],
    authLevel: "anonymous",
    route: "phone",
    handler: safe(async () => html(phonePage())),
});

functions.http("stepups", {
    methods: ["GET"],
    authLevel: "anonymous",
    route: "stepups",
    handler: safe(async (req) => {
        const list = await (await app()).fd.pendingStepUps(req.query.get("customerId") ?? "", req.query.get("passcode") ?? "");
        return json(200, { pending: list });
    }),
});

functions.http("stepupDecision", {
    methods: ["POST"],
    authLevel: "anonymous",
    route: "stepups/{code}/decision",
    handler: safe(async (req) => {
        const b = await body<Record<string, unknown>>(req);
        const su = await (await app()).fd.decideStepUp(req.params.code, str(b.customerId), str(b.passcode), b.approve === true);
        return json(200, su);
    }),
});

functions.http("jwks", {
    methods: ["GET"],
    authLevel: "anonymous",
    route: "jwks",
    handler: safe(async () => json(200, await jwks((await app()).keys))),
});

functions.http("health", {
    methods: ["GET"],
    authLevel: "anonymous",
    route: "health",
    handler: safe(async () => {
        const { store } = await app();
        const policies = await store.policies();
        return json(200, { ok: true, store: process.env.DATAVERSE_URL ? "dataverse" : "memory", policies: policies.length });
    }),
});
