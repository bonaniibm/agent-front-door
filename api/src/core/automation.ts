/**
 * Heuristic signals that a caller who did NOT declare itself as an AI agent is automated.
 *
 * This is deliberately simple and explainable. Real synthetic-voice / bot detection belongs to
 * specialised tools (for example Pindrop on voice). The point of Agent Front Door is the policy and
 * orchestration layer such tools feed: whatever the detector, "undisclosed automation never gets
 * write access".
 */

export interface AutomationSignals {
    score: number;
    signals: string[];
}

const SELF_DISCLOSURE =
    /\b(i am|i'm|this is)\s+(an?\s+)?(ai|automated|virtual|digital|personal)\s+(assistant|agent)\b|\bacting (for|on behalf of) (my|the) (user|principal|client|owner)\b/i;

/** key=value or KEY: value tokens, JSON objects, pipe-separated fields: machine-shaped messages. */
const STRUCTURED = /(\b[A-Z_]{3,}\s*[=:]\s*\S+.*\b[A-Z_]{3,}\s*[=:])|(^\s*\{[\s\S]*\}\s*$)|(\w+\s*=\s*[^\s;]+\s*[;|]\s*\w+\s*=)/;

const HIGH_RISK_WORDS = /(refund|chargeback|change[ _](the |my )?(delivery[ _]|shipping[ _])?address|update[ _](the |my )?address|redeem|gift[ _]?card|loyalty[ _]points|reset[ _](my )?password)/i;

export function selfDisclosed(text: string): boolean {
    return SELF_DISCLOSURE.test(text);
}

/**
 * @param utterances  the caller's messages in this conversation, oldest first
 * @param gapsMs      time between consecutive caller requests that reached the Front Door
 */
export function automationSignals(utterances: string[], gapsMs: number[] = []): AutomationSignals {
    const signals: string[] = [];
    let score = 0;

    const structured = utterances.filter((u) => STRUCTURED.test(u)).length;
    if (structured > 0) {
        signals.push(`structured_messages:${structured}`);
        score += structured >= 2 ? 0.45 : 0.35;
    }

    const first = utterances.slice(0, 2).join(" ");
    if (HIGH_RISK_WORDS.test(first)) {
        signals.push("high_risk_first");
        score += 0.2;
    }

    const fast = gapsMs.filter((g) => g >= 0 && g < 2500).length;
    if (fast >= 2) {
        signals.push(`fast_turns:${fast}`);
        score += 0.25;
    }

    const longest = Math.max(0, ...utterances.map((u) => u.length));
    const noCasualWords = utterances.length > 0 && utterances.every((u) => !/\b(hi|hello|hey|thanks|thank you|please|pls)\b/i.test(u));
    if (noCasualWords && longest > 40) {
        signals.push("no_conversational_markers");
        score += 0.1;
    }

    return { score: Math.min(1, Math.round(score * 100) / 100), signals };
}

export const SUSPECT_THRESHOLD = 0.6;
