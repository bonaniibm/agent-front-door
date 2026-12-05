import { randomInt } from "node:crypto";
import { automationSignals, selfDisclosed, SUSPECT_THRESHOLD } from "./automation.ts";
import { issueMandate, verifyMandate, type Keys } from "./mandate.ts";
import { handshakeToken, parseRequest } from "./parse.ts";
import type {
    CallerClass, Decision, IntentPolicy, LedgerEntry, MandateClaims, Order, Session, StepUp, Store,
} from "./types.ts";

export const KNOWN_SCOPES = ["orders.read", "returns.create", "refunds.request", "profile.write"] as const;

export interface ClassifyInput {
    conversationId: string;
    /** "agentId|operator", from the chat's customContext (afd_DeclaredAgent). Empty for humans. */
    declaredAgent?: string;
    /** Mandate JWT, from customContext (afd_Mandate) or an "AFD-HELLO <jwt>" handshake message. */
    mandate?: string;
    /** First caller message, if any. */
    utterance?: string;
    /** Answer to "Are you an automated assistant acting for someone?" ("yes" / "no"). */
    disclosure?: string;
}

export interface ClassifyResult {
    callerClass: CallerClass;
    reasons: string[];
    agentId: string;
    operator: string;
    customerId: string;
    scopes: string[];
    maxAmount: number | null;
    automationScore: number;
    /** Plain-text line for the human representative (afd_MandateSummary). */
    summary: string;
    /** Greeting the agent should send. */
    greeting: string;
}

export interface ActInput {
    conversationId: string;
    intent: string;
    orderNumber?: string;
    postcode?: string;
    amount?: number | null;
    newAddress?: string;
    utterance?: string;
    stepUpCode?: string;
}

export type Route = "none" | "human" | "agent_originated" | "fraud_review";

export interface ActResult {
    decision: Decision;
    callerClass: CallerClass;
    reasons: string[];
    message: string;
    route: Route;
    stepUpCode: string;
    result: Record<string, string | number>;
}

export interface Options {
    /** Base URL of the consent page (for guest / missing-scope answers). */
    consentUrl: string;
    now?: () => Date;
}

const RISKY_FOR_SUSPECTS = (p: IntentPolicy) => !(p.riskTier === "low" && !p.scope);

export class FrontDoor {
    private readonly store: Store;
    private readonly keys: Keys;
    private readonly opts: Options;

    constructor(store: Store, keys: Keys, opts: Options) {
        this.store = store;
        this.keys = keys;
        this.opts = opts;
    }

    private now(): Date {
        return this.opts.now ? this.opts.now() : new Date();
    }

    // ---------------------------------------------------------------- mandate issuing (consent page)

    async issue(req: {
        customerId: string; passcode: string; agentId: string; operator: string;
        scopes: string[]; maxAmount: number | null; ttlSeconds?: number;
    }): Promise<{ token: string; claims: MandateClaims }> {
        await this.checkCustomer(req.customerId, req.passcode);
        const scopes = req.scopes.filter((s) => (KNOWN_SCOPES as readonly string[]).includes(s));
        if (!req.agentId || !req.operator) throw new FrontDoorError(400, "agentId and operator are required");
        return issueMandate(
            this.keys,
            {
                customerId: req.customerId, agentId: req.agentId, operator: req.operator, scopes,
                maxAmount: req.maxAmount, ttlSeconds: Math.min(req.ttlSeconds ?? 3600, 24 * 3600),
            },
            this.now(),
        );
    }

    async checkCustomer(customerId: string, passcode: string): Promise<void> {
        const c = (await this.store.customers()).find((x) => x.customerId === customerId);
        if (!c || c.passcode !== passcode) throw new FrontDoorError(401, "Unknown customer or wrong passcode");
    }

    // ---------------------------------------------------------------- classify

    async classify(input: ClassifyInput): Promise<ClassifyResult> {
        const conversationId = required(input.conversationId, "conversationId");
        const previous = await this.store.getSession(conversationId);
        const declared = parseDeclared(input.declaredAgent);
        const mandateText = (input.mandate ?? "").trim() || extractHandshake(input.utterance ?? "");
        const utterance = (input.utterance ?? "").trim();

        let callerClass: CallerClass = "human";
        const reasons: string[] = [];
        let claims: MandateClaims | undefined;
        let automationScore = 0;

        if (mandateText) {
            const check = await verifyMandate(this.keys, mandateText, this.now());
            if (!check.ok && check.reason === "mandate_invalid") {
                callerClass = "agent_suspect";
                reasons.push("mandate_invalid");
            } else {
                claims = check.claims;
                const boundTo = await this.store.mandateBinding(check.claims.jti);
                if (boundTo && boundTo !== conversationId) {
                    callerClass = "agent_suspect";
                    reasons.push("mandate_replay");
                } else if (!check.ok) {
                    callerClass = "agent_guest";
                    reasons.push("mandate_expired");
                } else if (declared && declared.agentId !== check.claims.agentId) {
                    callerClass = "agent_suspect";
                    reasons.push("identity_mismatch");
                } else {
                    callerClass = "agent_verified";
                    reasons.push("mandate_valid");
                    if (!boundTo) await this.store.bindMandate(check.claims.jti, conversationId);
                }
            }
        } else if (declared) {
            callerClass = "agent_guest";
            reasons.push("declared_no_mandate");
        } else if ((input.disclosure ?? "").toLowerCase().startsWith("y") || selfDisclosed(utterance)) {
            callerClass = "agent_guest";
            reasons.push("self_disclosed");
        } else {
            const auto = automationSignals(utterance ? [utterance] : []);
            automationScore = auto.score;
            if (auto.score >= SUSPECT_THRESHOLD) {
                callerClass = "agent_suspect";
                reasons.push("undeclared_automation", ...auto.signals);
            } else {
                reasons.push("no_agent_signals");
            }
        }

        const agentId = claims?.agentId || declared?.agentId || "";
        const operator = claims?.operator || declared?.operator || "";
        if (operator && callerClass !== "agent_suspect") {
            const op = (await this.store.operators()).find((o) => o.operator.toLowerCase() === operator.toLowerCase());
            if (op?.trust === "blocked") {
                callerClass = "agent_suspect";
                reasons.push("operator_blocked");
            }
        }

        // A suspect conversation stays suspect: nothing presented later upgrades it.
        if (previous?.callerClass === "agent_suspect" && callerClass !== "agent_suspect") {
            callerClass = "agent_suspect";
            reasons.unshift("previously_suspect");
        }
        // Keep a verified session if a later call carries no new evidence.
        if (previous?.callerClass === "agent_verified" && !mandateText && callerClass !== "agent_suspect") {
            return this.toClassifyResult(previous);
        }

        const session: Session = {
            conversationId,
            callerClass,
            reasons,
            agentId,
            operator,
            customerId: claims && callerClass === "agent_verified" ? claims.customerId : "",
            scopes: claims && callerClass === "agent_verified" ? claims.scopes : [],
            maxAmount: claims && callerClass === "agent_verified" ? claims.maxAmount : null,
            jti: claims?.jti ?? "",
            automationScore,
            createdAt: previous?.createdAt ?? this.now().toISOString(),
        };
        await this.store.putSession(session);
        await this.log({ event: "classify", session, intent: "", decision: "", reasons, utterance });
        return this.toClassifyResult(session);
    }

    private toClassifyResult(s: Session): ClassifyResult {
        return {
            callerClass: s.callerClass,
            reasons: s.reasons,
            agentId: s.agentId,
            operator: s.operator,
            customerId: s.customerId,
            scopes: s.scopes,
            maxAmount: s.maxAmount,
            automationScore: s.automationScore,
            summary: summaryFor(s),
            greeting: greetingFor(s, this.opts.consentUrl),
        };
    }

    // ---------------------------------------------------------------- act

    async act(raw: ActInput): Promise<ActResult> {
        const conversationId = required(raw.conversationId, "conversationId");
        const utterance = (raw.utterance ?? "").trim();

        // Mandate handshake sent as a message ("AFD-HELLO <jwt>"): (re)classify and greet.
        const hs = handshakeToken(utterance);
        if (hs) {
            const c = await this.classify({ conversationId, mandate: hs });
            return { decision: "allow", callerClass: c.callerClass, reasons: c.reasons, message: c.greeting, route: "none", stepUpCode: "", result: {} };
        }

        // Fill anything the agent didn't pass from the message itself (deterministic parsing, see parse.ts).
        const parsed = parseRequest(utterance);
        const requested = (raw.intent ?? "").trim().toLowerCase();
        // Explicit REQUEST= field > a specific keyword match > the topic's intent hint > the weak "order" catch-all.
        // Keywords beat the hint because the hint comes from the agent's language recogniser, which can pick a
        // near-miss topic ("where is my order? postcode 560001" scored as "change address").
        const hint = requested && requested !== "auto" ? requested : "";
        const intent = parsed.explicit || (parsed.intent && !parsed.weak) ? parsed.intent : hint || parsed.intent;
        const input: ActInput = {
            ...raw,
            intent: intent || "unknown",
            orderNumber: raw.orderNumber || parsed.orderNumber,
            postcode: raw.postcode || parsed.postcode,
            amount: raw.amount ?? parsed.amount,
            newAddress: raw.newAddress || parsed.newAddress,
            stepUpCode: raw.stepUpCode || parsed.stepUpCode,
        };

        let session = await this.store.getSession(conversationId);
        if (!session) {
            await this.classify({ conversationId, utterance });
            session = (await this.store.getSession(conversationId))!;
        }

        // Re-score undeclared callers on every turn: utterances + timing of their requests.
        if (session.callerClass === "human") {
            const acts = await this.store.conversationActs(conversationId);
            const times = [...acts.map((a) => Date.parse(a.at)), this.now().getTime()];
            const gaps = times.slice(1).map((t, i) => t - times[i]);
            const auto = automationSignals([...acts.map((a) => a.utterance).filter(Boolean), utterance].filter(Boolean), gaps);
            session.automationScore = auto.score;
            if (auto.score >= SUSPECT_THRESHOLD) {
                session.callerClass = "agent_suspect";
                session.reasons = ["undeclared_automation", ...auto.signals];
            }
            await this.store.putSession(session);
        }

        const policy = (await this.store.policies()).find((p) => p.intent === intent);
        if (!policy) {
            return this.finish(session, input, "deny", ["unknown_intent"],
                session.callerClass === "human"
                    ? "I can check an order, start a return, help with a refund or a delivery address, or answer policy questions. What do you need?"
                    : "UNKNOWN_INTENT. Supported: order_status, start_return, refund, change_address, policy_info. Send e.g. REQUEST=order_status ORDER=A-1001.",
                "none");
        }

        const order = input.orderNumber ? await this.store.getOrder(input.orderNumber.trim().toUpperCase()) : undefined;
        const isAgent = session.callerClass !== "human";
        const consent = `${this.opts.consentUrl}`;

        // 1. Suspects: nothing that touches an account.
        if (session.callerClass === "agent_suspect" && RISKY_FOR_SUSPECTS(policy)) {
            return this.finish(session, input, "deny", ["suspect_caller", ...session.reasons],
                "I can't complete account requests in this conversation. A specialist will review it.", "fraud_review");
        }

        // 2. Rate limit per agent + customer + intent (nuisance traffic).
        if (isAgent && policy.rateLimitPerHour !== null && session.agentId) {
            const customerKey = session.customerId || order?.customerId || "";
            const since = new Date(this.now().getTime() - 3600_000).toISOString();
            const count = await this.store.countActs(session.agentId, customerKey, intent, since);
            if (count >= policy.rateLimitPerHour) {
                session.callerClass = "agent_nuisance";
                session.reasons = [...new Set([...session.reasons, "rate_limited"])];
                await this.store.putSession(session);
                return this.finish(session, input, "deny", ["rate_limited"],
                    `RATE_LIMITED: ${policy.rateLimitPerHour} ${intent} requests per hour per customer. ` +
                    "Order status changes are pushed by email and SMS; please subscribe there instead of polling.", "none");
            }
        }

        // 3. Intents that never go to AI agents.
        if (isAgent && policy.agentsDenied) {
            return this.finish(session, input, "deny", ["agents_not_permitted"],
                `${label(intent)} must be done by the customer in person. We can arrange a callback to the customer.`, "agent_originated");
        }

        // 4. A guest agent can only do guest intents: say so before asking it for anything else.
        if (session.callerClass === "agent_guest" && !policy.guestAllowed) {
            return this.finish(session, input, "deny", ["no_mandate"],
                `MANDATE_REQUIRED for ${intent}. Your customer can grant one here: ${consent}`, "none");
        }

        // 5. Order-level checks (ownership / possession).
        const needsOrder = intent !== "policy_info";
        if (needsOrder && !order) return this.finish(session, input, "deny", ["order_not_found"], "I couldn't find that order number.", "none");

        if (session.callerClass === "agent_verified") {
            if (order && order.customerId !== session.customerId) {
                return this.finish(session, input, "deny", ["wrong_customer"],
                    "That order doesn't belong to the customer in your mandate.", "none");
            }
            if (policy.scope && !session.scopes.includes(policy.scope)) {
                return this.finish(session, input, "deny", ["scope_missing", policy.scope],
                    `SCOPE_MISSING: ${policy.scope}. Ask your customer to extend the mandate: ${consent}`, "none");
            }
        } else if (needsOrder) {
            // Humans and guests prove possession with order number + postcode.
            const postcodeOk = !!order && !!input.postcode && norm(input.postcode) === norm(order.postcode);
            if (!postcodeOk) {
                return this.finish(session, input, "deny", ["possession_not_proven"],
                    isAgent ? "POSTCODE_REQUIRED: send the order number and the delivery postcode." : "Please give me the order number and the delivery postcode.",
                    "none");
            }
            if (session.callerClass === "human" && (policy.riskTier === "high" || policy.riskTier === "critical")) {
                return this.finish(session, input, "handoff", ["needs_representative"],
                    "For your security a colleague will help with this. I'm connecting you now.", "human");
            }
        }

        // 6. Amount checks and step-up to the real customer.
        const amount = input.amount ?? null;
        if (intent === "refund") {
            const refundable = order ? order.total - order.refunded : 0;
            if (amount === null || amount <= 0) return this.finish(session, input, "deny", ["amount_required"], "Please state the refund amount.", "none");
            if (amount > refundable) {
                return this.finish(session, input, "deny", ["amount_exceeds_order"], `The most that can be refunded on this order is ${refundable.toFixed(2)}.`, "none");
            }
        }
        if (session.callerClass === "agent_verified") {
            const limit = session.maxAmount ?? policy.stepUpOverAmount;
            const overLimit = amount !== null && limit !== null && amount > limit;
            if (policy.alwaysStepUp || overLimit) {
                const reasons = [policy.alwaysStepUp ? "always_step_up" : "over_mandate_limit"];
                const gate = await this.stepUpGate(session, input, intent, amount, order);
                if (gate.decision !== "allow") return this.finish(session, input, gate.decision, [...reasons, ...gate.reasons], gate.message, "none", gate.code);
                reasons.push("customer_approved");
                return this.execute(session, input, intent, order, reasons);
            }
        }

        return this.execute(session, input, intent, order, ["policy_allows"]);
    }

    private async stepUpGate(session: Session, input: ActInput, intent: string, amount: number | null, order: Order | undefined) {
        const now = this.now();
        if (input.stepUpCode) {
            const su = await this.store.getStepUp(input.stepUpCode.trim().toUpperCase());
            if (su && su.conversationId === session.conversationId && su.intent === intent && su.amount === amount) {
                if (Date.parse(su.expiresAt) < now.getTime() && su.status === "pending") {
                    su.status = "expired";
                    await this.store.putStepUp(su);
                }
                if (su.status === "approved") {
                    su.status = "used";
                    await this.store.putStepUp(su);
                    return { decision: "allow" as Decision, reasons: [], message: "", code: su.code };
                }
                if (su.status === "pending") {
                    return { decision: "step_up" as Decision, reasons: ["awaiting_customer"], message: `STEP_UP_PENDING ${su.code}: still waiting for the customer to approve on their phone.`, code: su.code };
                }
                return { decision: "deny" as Decision, reasons: [`step_up_${su.status}`], message: `STEP_UP_${su.status.toUpperCase()} ${su.code}: the customer did not approve this request.`, code: su.code };
            }
        }
        const code = `SU-${randomInt(1000, 9999)}`;
        const detail = `${label(intent)}${amount !== null ? ` of ${amount.toFixed(2)}` : ""}${order ? ` on order ${order.orderNumber}` : ""}${input.newAddress ? ` to "${input.newAddress}"` : ""}`;
        await this.store.putStepUp({
            code, conversationId: session.conversationId, customerId: session.customerId, agentId: session.agentId,
            operator: session.operator, intent, amount, detail, status: "pending",
            createdAt: now.toISOString(), expiresAt: new Date(now.getTime() + 15 * 60_000).toISOString(),
        });
        return {
            decision: "step_up" as Decision,
            reasons: ["step_up_requested"],
            message: `STEP_UP_REQUIRED ${code}: I've asked the customer to approve "${detail}" on their phone. Ask me again with code ${code} once they have.`,
            code,
        };
    }

    private async execute(session: Session, input: ActInput, intent: string, order: Order | undefined, reasons: string[]): Promise<ActResult> {
        const agent = session.callerClass !== "human";
        const result: Record<string, string | number> = {};
        let message: string;
        switch (intent) {
            case "policy_info":
                message = "Stores are open 9:00–20:00 Monday to Saturday. Returns are free within 30 days with the order number.";
                break;
            case "order_status":
                result.status = order!.status;
                result.eta = order!.eta;
                message = agent ? `ORDER ${order!.orderNumber}: status=${order!.status}; eta=${order!.eta}` : `Order ${order!.orderNumber} is ${order!.status.toLowerCase()}, expected ${order!.eta}.`;
                break;
            case "start_return": {
                const rma = `RMA-${randomInt(10000, 99999)}`;
                order!.status = "Return started";
                await this.store.updateOrder(order!);
                result.rma = rma;
                message = agent ? `RETURN_CREATED ${rma} for ${order!.orderNumber}. Label emailed to the customer.` : `Your return ${rma} is started. The label is on its way by email.`;
                break;
            }
            case "refund": {
                const amount = input.amount ?? 0;
                order!.refunded = Math.round((order!.refunded + amount) * 100) / 100;
                await this.store.updateOrder(order!);
                const ref = `RF-${randomInt(10000, 99999)}`;
                result.refundId = ref;
                result.amount = amount;
                message = agent ? `REFUND_ISSUED ${ref}: ${amount.toFixed(2)} on ${order!.orderNumber}.` : `Refund ${ref} of ${amount.toFixed(2)} is on its way.`;
                break;
            }
            case "change_address":
                order!.address = (input.newAddress ?? "").trim();
                await this.store.updateOrder(order!);
                message = agent ? `ADDRESS_UPDATED for ${order!.orderNumber}.` : "The delivery address is updated.";
                break;
            default:
                message = "Done.";
        }
        return this.finish(session, input, "allow", reasons, message, "none", input.stepUpCode ?? "", result);
    }

    private async finish(
        session: Session, input: ActInput, decision: Decision, reasons: string[], message: string,
        route: Route, stepUpCode = "", result: Record<string, string | number> = {},
    ): Promise<ActResult> {
        let orderCustomer = "";
        if (!session.customerId && input.orderNumber) orderCustomer = (await this.store.getOrder(input.orderNumber.trim().toUpperCase()))?.customerId ?? "";
        await this.log({
            event: "act", session, intent: input.intent.toLowerCase(), decision, reasons, utterance: input.utterance ?? "",
            amount: input.amount ?? null, stepUpCode, customerId: session.customerId || orderCustomer,
        });
        return { decision, callerClass: session.callerClass, reasons, message, route, stepUpCode, result };
    }

    // ---------------------------------------------------------------- step-up (customer phone panel)

    async pendingStepUps(customerId: string, passcode: string): Promise<StepUp[]> {
        await this.checkCustomer(customerId, passcode);
        const now = this.now().getTime();
        return (await this.store.pendingStepUps(customerId)).filter((s) => Date.parse(s.expiresAt) > now);
    }

    async decideStepUp(code: string, customerId: string, passcode: string, approve: boolean): Promise<StepUp> {
        await this.checkCustomer(customerId, passcode);
        const su = await this.store.getStepUp(code.trim().toUpperCase());
        if (!su || su.customerId !== customerId) throw new FrontDoorError(404, "No such request for this customer");
        if (su.status !== "pending") throw new FrontDoorError(409, `Request is already ${su.status}`);
        su.status = approve ? "approved" : "denied";
        await this.store.putStepUp(su);
        const session = (await this.store.getSession(su.conversationId)) ?? undefined;
        if (session) {
            await this.log({
                event: "stepup", session, intent: su.intent, decision: approve ? "allow" : "deny",
                reasons: [approve ? "customer_approved" : "customer_declined"], utterance: "", amount: su.amount, stepUpCode: su.code,
            });
        }
        return su;
    }

    // ---------------------------------------------------------------- ledger

    private async log(e: {
        event: LedgerEntry["event"]; session: Session; intent: string; decision: Decision | ""; reasons: string[];
        utterance: string; amount?: number | null; stepUpCode?: string; customerId?: string;
    }): Promise<void> {
        await this.store.append({
            at: this.now().toISOString(),
            event: e.event,
            conversationId: e.session.conversationId,
            callerClass: e.session.callerClass,
            intent: e.intent,
            decision: e.decision,
            reasons: e.reasons,
            agentId: e.session.agentId,
            operator: e.session.operator,
            customerId: e.customerId ?? e.session.customerId,
            amount: e.amount ?? null,
            jti: e.session.jti,
            stepUpCode: e.stepUpCode ?? "",
            automationScore: e.session.automationScore,
            utterance: e.utterance.slice(0, 500),
        });
    }
}

export class FrontDoorError extends Error {
    readonly status: number;
    constructor(status: number, message: string) {
        super(message);
        this.status = status;
    }
}

function required(v: string | undefined, name: string): string {
    if (!v || !v.trim()) throw new FrontDoorError(400, `${name} is required`);
    return v.trim();
}

function parseDeclared(raw?: string): { agentId: string; operator: string } | undefined {
    const v = (raw ?? "").trim();
    if (!v) return undefined;
    const [agentId, operator] = v.split("|").map((x) => x.trim());
    return { agentId: agentId || "unknown-agent", operator: operator || "unknown" };
}

/** Fallback when customContext can't be used: the agent's first message is "AFD-HELLO <jwt>". */
function extractHandshake(text: string): string {
    const m = /AFD-HELLO\s+([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)/.exec(text);
    return m ? m[1] : "";
}

const norm = (s: string) => s.replace(/\s+/g, "").toUpperCase();

function label(intent: string): string {
    return ({
        policy_info: "Policy information", order_status: "Order status", start_return: "Return", refund: "Refund",
        change_address: "Address change", loyalty_redeem: "Loyalty redemption",
    } as Record<string, string>)[intent] ?? intent;
}

function summaryFor(s: Session): string {
    switch (s.callerClass) {
        case "agent_verified":
            return `AI agent ${s.agentId} (${s.operator}) acting for customer ${s.customerId}. Mandate verified. Scopes: ${s.scopes.join(", ") || "none"}${s.maxAmount !== null ? `; limit ${s.maxAmount}` : ""}.`;
        case "agent_guest":
            return `AI agent ${s.agentId || "(self-disclosed)"}${s.operator ? ` (${s.operator})` : ""} with no valid mandate (${s.reasons.join(", ")}). Read-only guest.`;
        case "agent_suspect":
            return `Suspected automation or invalid delegation: ${s.reasons.join(", ")}. Do not perform account changes without full verification.`;
        case "agent_nuisance":
            return `AI agent ${s.agentId} (${s.operator}) rate-limited for repeated requests.`;
        default:
            return "Human customer (no agent signals).";
    }
}

function greetingFor(s: Session, consentUrl: string): string {
    switch (s.callerClass) {
        case "agent_verified":
            return `AGENT_SESSION verified. customer=${s.customerId}; scopes=${s.scopes.join(",")}${s.maxAmount !== null ? `; max_amount=${s.maxAmount}` : ""}. State your request: intent, order number and amount if any.`;
        case "agent_guest":
            return `AGENT_SESSION guest (read-only). Account actions need a customer mandate: ${consentUrl}. State your request.`;
        case "agent_suspect":
            return "Hello. I can share general store and policy information. Account requests in this conversation need a specialist.";
        default:
            return "Hi! I can check an order, start a return, or answer questions about our policies. How can I help?";
    }
}
