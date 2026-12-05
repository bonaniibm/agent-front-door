/**
 * Pulls the request apart from the raw message, so the Copilot Studio agent can stay thin and the same
 * parsing serves humans ("where is my order A-1001, pin 560001?") and agents ("REQUEST=refund ORDER=A-1001 AMOUNT=180").
 * Deterministic on purpose: authorisation never depends on a language model's reading of the message.
 */
export interface ParsedRequest {
    intent: string;
    /** The intent came from an explicit REQUEST=/INTENT=/ACTION= field. */
    explicit: boolean;
    /** Only the weak catch-all matched (the word "order" or "delivery"): a topic's intent hint should win. */
    weak: boolean;
    orderNumber: string;
    postcode: string;
    amount: number | null;
    newAddress: string;
    stepUpCode: string;
}

const EXPLICIT_INTENT = /\b(?:REQUEST|INTENT|ACTION)\s*[=:]\s*([a-z_]+)/i;

const INTENT_RULES: [string, RegExp][] = [
    ["policy_info", /\b(store hours|opening hours|open(ing)? times?|when are you open|return policy|refund policy|policies|policy)\b/i],
    ["loyalty_redeem", /\b(loyalty|reward points|my points|redeem|gift ?card)\b/i],
    ["change_address", /\b(change|update|new|wrong)[ _](the |my )?(delivery[ _]|shipping[ _])?address\b|\bdeliver (it )?to (a )?different address\b/i],
    ["refund", /\b(refund|money back|reimburse|chargeback|compensat)/i],
    ["start_return", /\b(return|send (it )?back|rma)\b/i],
    ["order_status", /\b(where('s)?|status|track|tracking|eta|arriv\w*|shipped|dispatched)\b/i],
];
/** Matches almost any shopping message, so it only decides when nothing more specific (or no topic hint) does. */
const WEAK_ORDER_STATUS = /\b(order|deliver(y|ed)?|parcel|package)\b/i;

export function detectIntent(text: string): string {
    return detect(text).intent;
}

function detect(text: string): { intent: string; weak: boolean } {
    const explicit = EXPLICIT_INTENT.exec(text);
    if (explicit) return { intent: explicit[1].toLowerCase(), weak: false };
    for (const [intent, re] of INTENT_RULES) if (re.test(text)) return { intent, weak: false };
    if (WEAK_ORDER_STATUS.test(text)) return { intent: "order_status", weak: true };
    return { intent: "", weak: false };
}

export function parseRequest(text: string): ParsedRequest {
    const t = text ?? "";
    const order = /\b([A-Z])-?(\d{4})\b/i.exec(t);
    const stepUp = /\bSU-?(\d{4})\b/i.exec(t);
    const postcode = /\b(?:POSTCODE|PIN(?:CODE)?|ZIP)\s*[=:]?\s*(\d{5,6})\b/i.exec(t) ?? /\b(\d{6})\b/.exec(t);
    // Amount: explicit field, currency-marked, or "refund ... 180". Order/postcode/step-up digits are removed first.
    const scrubbed = t
        .replace(/\b[A-Z]-?\d{4}\b/gi, " ")
        .replace(/\bSU-?\d{4}\b/gi, " ")
        .replace(postcode ? new RegExp(`\\b${postcode[1]}\\b`, "g") : /$^/, " ");
    const amount =
        /\bAMOUNT\s*[=:]\s*(\d+(?:\.\d{1,2})?)/i.exec(scrubbed) ??
        /(?:₹|\$|€|£|\brs\.?|\binr|\busd|\beur)\s*(\d+(?:\.\d{1,2})?)/i.exec(scrubbed) ??
        /(\d+(?:\.\d{1,2})?)\s*(?:₹|\$|€|£|rs\b|rupees|inr|usd|dollars|eur)/i.exec(scrubbed) ??
        /(\d+(?:\.\d{1,2})?)\s*(?:back|refund)\b/i.exec(scrubbed) ??
        /\b(?:refund|back|of|for)\b[^\d]{0,20}(\d+(?:\.\d{1,2})?)/i.exec(scrubbed);
    const address = /\bNEW_ADDRESS\s*[=:]\s*(.+?)(?:\s+[A-Z_]{3,}\s*[=:]|$)/.exec(t) ?? /\baddress\b.*?\bto\s+(.+)$/i.exec(t);
    const detected = detect(t);
    return {
        intent: detected.intent,
        explicit: EXPLICIT_INTENT.test(t),
        weak: detected.weak,
        orderNumber: order ? `${order[1].toUpperCase()}-${order[2]}` : "",
        postcode: postcode ? postcode[1] : "",
        amount: amount ? Number(amount[1]) : null,
        newAddress: address ? address[1].trim().replace(/[.]$/, "") : "",
        stepUpCode: stepUp ? `SU-${stepUp[1]}` : "",
    };
}

/** "AFD-HELLO <jwt>": mandate handshake sent as a message when customContext isn't available. */
export function handshakeToken(text: string): string {
    const m = /AFD-HELLO\s+([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)/.exec(text ?? "");
    return m ? m[1] : "";
}
