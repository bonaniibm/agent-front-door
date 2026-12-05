import { createHash } from "node:crypto";
import type {
    AgentOperator, Customer, IntentPolicy, LedgerEntry, Order, OperatorTrust, RiskTier, Session, StepUp, Store,
} from "./types.ts";

/**
 * Store on Dataverse (solution "AgentFrontDoor", prefix afd).
 * Admin-facing tables: afd_intentpolicy, afd_agentoperator, afd_ledger, afd_demoorder, afd_democustomer.
 * Internal state (sessions, mandate bindings, step-ups) lives in afd_state as key/value rows.
 *
 * Auth: client credentials of an app registration that is an application user in the environment.
 */
export interface DataverseConfig {
    url: string;
    tenantId: string;
    clientId: string;
    clientSecret: string;
}

type Row = Record<string, unknown>;

export class DataverseStore implements Store {
    private readonly api: string;
    private readonly cfg: DataverseConfig;
    private token: { value: string; expires: number } | undefined;
    private cache = new Map<string, { at: number; value: unknown }>();

    constructor(cfg: DataverseConfig) {
        this.cfg = { ...cfg, url: cfg.url.replace(/\/$/, "") };
        this.api = `${this.cfg.url}/api/data/v9.2`;
    }

    // ------------------------------------------------------------------ http

    private async accessToken(): Promise<string> {
        if (this.token && this.token.expires > Date.now() + 60_000) return this.token.value;
        const res = await fetch(`https://login.microsoftonline.com/${this.cfg.tenantId}/oauth2/v2.0/token`, {
            method: "POST",
            headers: { "Content-Type": "application/x-www-form-urlencoded" },
            body: new URLSearchParams({
                grant_type: "client_credentials",
                client_id: this.cfg.clientId,
                client_secret: this.cfg.clientSecret,
                scope: `${this.cfg.url}/.default`,
            }),
        });
        const body = (await res.json()) as { access_token?: string; expires_in?: number; error_description?: string };
        if (!res.ok || !body.access_token) throw new Error(`Dataverse token failed: ${body.error_description ?? res.status}`);
        this.token = { value: body.access_token, expires: Date.now() + (body.expires_in ?? 3600) * 1000 };
        return this.token.value;
    }

    private async call(method: string, path: string, body?: unknown): Promise<Row> {
        const res = await fetch(`${this.api}/${path}`, {
            method,
            headers: {
                Authorization: `Bearer ${await this.accessToken()}`,
                "Content-Type": "application/json; charset=utf-8",
                Accept: "application/json",
                "OData-MaxVersion": "4.0",
                "OData-Version": "4.0",
                // No Prefer: odata.include-annotations="none" here: Dataverse answers it with an empty 500.
            },
            body: body === undefined ? undefined : JSON.stringify(body),
        });
        const text = await res.text();
        if (!res.ok) throw new Error(`Dataverse ${method} ${path.split("?")[0]} -> ${res.status} ${text.slice(0, 300)}`);
        return text ? (JSON.parse(text) as Row) : {};
    }

    private async list(path: string): Promise<Row[]> {
        return ((await this.call("GET", path)).value as Row[]) ?? [];
    }

    private async cached<T>(key: string, ttlMs: number, load: () => Promise<T>): Promise<T> {
        const hit = this.cache.get(key);
        if (hit && Date.now() - hit.at < ttlMs) return hit.value as T;
        const value = await load();
        this.cache.set(key, { at: Date.now(), value });
        return value;
    }

    // ------------------------------------------------------------------ reference data (cached 30 s)

    customers(): Promise<Customer[]> {
        return this.cached("customers", 30_000, async () =>
            (await this.list("afd_democustomers?$select=afd_name,afd_customerid,afd_passcode")).map((r) => ({
                customerId: s(r.afd_customerid), name: s(r.afd_name), passcode: s(r.afd_passcode),
            })),
        );
    }

    policies(): Promise<IntentPolicy[]> {
        return this.cached("policies", 30_000, async () =>
            (await this.list("afd_intentpolicies?$filter=statecode eq 0")).map((r) => ({
                intent: s(r.afd_name).toLowerCase(),
                riskTier: (s(r.afd_risktier) || "high") as RiskTier,
                guestAllowed: r.afd_guestallowed === true,
                scope: s(r.afd_scope),
                stepUpOverAmount: num(r.afd_stepupoveramount),
                alwaysStepUp: r.afd_alwaysstepup === true,
                agentsDenied: r.afd_agentsdenied === true,
                rateLimitPerHour: num(r.afd_ratelimitperhour),
            })),
        );
    }

    operators(): Promise<AgentOperator[]> {
        return this.cached("operators", 30_000, async () =>
            (await this.list("afd_agentoperators?$select=afd_name,afd_trust,afd_note&$filter=statecode eq 0")).map((r) => ({
                operator: s(r.afd_name), trust: (s(r.afd_trust) || "unknown") as OperatorTrust, note: s(r.afd_note),
            })),
        );
    }

    // ------------------------------------------------------------------ demo orders

    async getOrder(orderNumber: string): Promise<Order | undefined> {
        const r = (await this.list(`afd_demoorders?$filter=afd_name eq '${q(orderNumber)}'&$top=1`))[0];
        if (!r) return undefined;
        return {
            orderNumber: s(r.afd_name), customerId: s(r.afd_customerid), customerName: s(r.afd_customername),
            postcode: s(r.afd_postcode), status: s(r.afd_status), eta: s(r.afd_eta), total: num(r.afd_total) ?? 0,
            address: s(r.afd_address), refunded: num(r.afd_refunded) ?? 0,
        };
    }

    async updateOrder(o: Order): Promise<void> {
        const r = (await this.list(`afd_demoorders?$select=afd_demoorderid&$filter=afd_name eq '${q(o.orderNumber)}'&$top=1`))[0];
        if (!r) return;
        await this.call("PATCH", `afd_demoorders(${s(r.afd_demoorderid)})`, {
            afd_status: o.status, afd_address: o.address, afd_refunded: o.refunded,
        });
    }

    // ------------------------------------------------------------------ key/value state

    private async getState(key: string): Promise<{ id: string; value: string } | undefined> {
        const r = (await this.list(`afd_states?$select=afd_stateid,afd_value&$filter=afd_name eq '${q(stateKey(key))}'&$top=1`))[0];
        return r ? { id: s(r.afd_stateid), value: s(r.afd_value) } : undefined;
    }

    private async putState(key: string, value: string, tag: string): Promise<void> {
        const existing = await this.getState(key);
        if (existing) await this.call("PATCH", `afd_states(${existing.id})`, { afd_value: value, afd_tag: tag });
        else await this.call("POST", "afd_states", { afd_name: stateKey(key), afd_value: value, afd_tag: tag });
    }

    async getSession(id: string): Promise<Session | undefined> {
        const r = await this.getState(`session:${id}`);
        return r ? (JSON.parse(r.value) as Session) : undefined;
    }

    putSession(x: Session): Promise<void> {
        return this.putState(`session:${x.conversationId}`, JSON.stringify(x), x.callerClass);
    }

    async mandateBinding(jti: string): Promise<string | undefined> {
        return (await this.getState(`mandate:${jti}`))?.value;
    }

    bindMandate(jti: string, conversationId: string): Promise<void> {
        return this.putState(`mandate:${jti}`, conversationId, "binding");
    }

    async getStepUp(code: string): Promise<StepUp | undefined> {
        const r = await this.getState(`stepup:${code}`);
        return r ? (JSON.parse(r.value) as StepUp) : undefined;
    }

    putStepUp(x: StepUp): Promise<void> {
        return this.putState(`stepup:${x.code}`, JSON.stringify(x), `${x.customerId}|${x.status}`);
    }

    async pendingStepUps(customerId: string): Promise<StepUp[]> {
        const rows = await this.list(`afd_states?$select=afd_value&$filter=afd_tag eq '${q(customerId)}|pending'&$orderby=createdon desc&$top=20`);
        return rows.map((r) => JSON.parse(s(r.afd_value)) as StepUp);
    }

    // ------------------------------------------------------------------ ledger

    async append(e: LedgerEntry): Promise<void> {
        await this.call("POST", "afd_ledgers", {
            afd_name: `${e.event} ${e.intent || "-"} ${e.decision || e.callerClass}`.slice(0, 100),
            afd_at: e.at,
            afd_event: e.event,
            afd_conversationid: ledgerConversationId(e.conversationId),
            afd_callerclass: e.callerClass,
            afd_intent: e.intent,
            afd_decision: e.decision,
            afd_reasons: e.reasons.join(",").slice(0, 400),
            afd_agentid: e.agentId.slice(0, 100),
            afd_operator: e.operator.slice(0, 100),
            afd_customerid: e.customerId,
            afd_amount: e.amount,
            afd_jti: e.jti,
            afd_stepupcode: e.stepUpCode,
            afd_automationscore: e.automationScore,
            afd_utterance: redactTokens(e.utterance).slice(0, 2000),
        });
    }

    async ledger(sinceIso: string, limit: number): Promise<LedgerEntry[]> {
        const rows = await this.list(`afd_ledgers?$filter=afd_at ge '${q(sinceIso)}'&$orderby=afd_at desc&$top=${Math.min(limit, 5000)}`);
        return rows.map(toEntry);
    }

    async countActs(agentId: string, customerId: string, intent: string, sinceIso: string): Promise<number> {
        const rows = await this.list(
            `afd_ledgers?$select=afd_ledgerid&$filter=afd_event eq 'act' and afd_agentid eq '${q(agentId)}' and afd_customerid eq '${q(customerId)}' and afd_intent eq '${q(intent)}' and afd_at ge '${q(sinceIso)}'&$top=500`,
        );
        return rows.length;
    }

    async conversationActs(conversationId: string): Promise<LedgerEntry[]> {
        const rows = await this.list(`afd_ledgers?$filter=afd_event eq 'act' and afd_conversationid eq '${q(ledgerConversationId(conversationId))}'&$orderby=afd_at asc&$top=200`);
        return rows.map(toEntry);
    }
}

function toEntry(r: Row): LedgerEntry {
    return {
        at: s(r.afd_at), event: s(r.afd_event) as LedgerEntry["event"], conversationId: s(r.afd_conversationid),
        callerClass: s(r.afd_callerclass) as LedgerEntry["callerClass"], intent: s(r.afd_intent),
        decision: s(r.afd_decision) as LedgerEntry["decision"], reasons: s(r.afd_reasons) ? s(r.afd_reasons).split(",") : [],
        agentId: s(r.afd_agentid), operator: s(r.afd_operator), customerId: s(r.afd_customerid), amount: num(r.afd_amount),
        jti: s(r.afd_jti), stepUpCode: s(r.afd_stepupcode), automationScore: num(r.afd_automationscore) ?? 0, utterance: s(r.afd_utterance),
    };
}

const s = (v: unknown): string => (v === null || v === undefined ? "" : String(v));
const num = (v: unknown): number | null => (v === null || v === undefined || v === "" ? null : Number(v));
/** OData string literal escape. */
/** A string literal for an OData filter, URL-encoded (conversation ids can hold "|", "&", "#"...). */
const q = (v: string): string => encodeURIComponent(v.replace(/'/g, "''"));

/**
 * afd_state.afd_name holds 200 characters. Contact Center conversation ids can be long, so a longer key
 * keeps its prefix ("session:") and replaces the rest with a SHA-256 digest.
 */
export function stateKey(key: string): string {
    if (key.length <= 200) return key;
    const colon = key.indexOf(":");
    return `${key.slice(0, colon + 1)}sha256-${createHash("sha256").update(key).digest("hex")}`;
}

/** The ledger is read by people: never store a bearer token (a mandate sent as "AFD-HELLO <jwt>"). */
export const redactTokens = (text: string): string =>
    text.replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, "[mandate]");

/** afd_ledger.afd_conversationid holds 400 characters (setup-dataverse widens older installs). */
const ledgerConversationId = (id: string): string => (id.length <= 400 ? id : id.slice(0, 400));
