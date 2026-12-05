import type { CallerClass, LedgerEntry } from "./types.ts";

export interface ClassScore {
    callerClass: CallerClass;
    conversations: number;
    actions: number;
    allowed: number;
    steppedUp: number;
    denied: number;
    handedOff: number;
    /** Conversations with at least one completed account action (not just info) and no hand-off. */
    resolvedWithoutHuman: number;
}

export interface Scorecard {
    since: string;
    classes: ClassScore[];
    highRiskBlocked: number;
    stepUps: { requested: number; approved: number; declined: number };
    topDenyReasons: { reason: string; count: number }[];
}

const ACCOUNT_INTENTS = new Set(["order_status", "start_return", "refund", "change_address", "loyalty_redeem"]);
const HIGH_RISK = new Set(["refund", "change_address", "loyalty_redeem"]);
const CLASSES: CallerClass[] = ["human", "agent_verified", "agent_guest", "agent_suspect", "agent_nuisance"];

export function scorecard(entries: LedgerEntry[], since: string): Scorecard {
    // A conversation counts under its LAST class (a human can become suspect mid-way).
    const lastClass = new Map<string, CallerClass>();
    for (const e of [...entries].sort((a, b) => a.at.localeCompare(b.at))) lastClass.set(e.conversationId, e.callerClass);

    const classes = CLASSES.map((c): ClassScore => {
        const convs = [...lastClass].filter(([, k]) => k === c).map(([id]) => id);
        const set = new Set(convs);
        const acts = entries.filter((e) => e.event === "act" && set.has(e.conversationId));
        const resolved = convs.filter((id) => {
            const mine = acts.filter((a) => a.conversationId === id);
            return mine.some((a) => a.decision === "allow" && ACCOUNT_INTENTS.has(a.intent)) && !mine.some((a) => a.decision === "handoff");
        }).length;
        return {
            callerClass: c,
            conversations: convs.length,
            actions: acts.length,
            allowed: acts.filter((a) => a.decision === "allow").length,
            steppedUp: acts.filter((a) => a.decision === "step_up").length,
            denied: acts.filter((a) => a.decision === "deny").length,
            handedOff: acts.filter((a) => a.decision === "handoff").length,
            resolvedWithoutHuman: resolved,
        };
    });

    const acts = entries.filter((e) => e.event === "act");
    const reasons = new Map<string, number>();
    for (const a of acts.filter((x) => x.decision === "deny")) for (const r of a.reasons.slice(0, 1)) reasons.set(r, (reasons.get(r) ?? 0) + 1);
    const stepRows = entries.filter((e) => e.event === "stepup");

    return {
        since,
        classes,
        highRiskBlocked: acts.filter((a) => HIGH_RISK.has(a.intent) && a.decision === "deny" && a.callerClass !== "human").length,
        stepUps: {
            requested: acts.filter((a) => a.reasons.includes("step_up_requested")).length,
            approved: stepRows.filter((e) => e.decision === "allow").length,
            declined: stepRows.filter((e) => e.decision === "deny").length,
        },
        topDenyReasons: [...reasons].map(([reason, count]) => ({ reason, count })).sort((a, b) => b.count - a.count).slice(0, 8),
    };
}
