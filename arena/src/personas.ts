// The seven callers of the Assistant Arena. Each one is a script: what it declares when the chat starts
// (customContext), and what it says. People type slowly and conversationally; AI assistants send fast,
// structured requests. Customer C-1042 (Maya Rao, passcode 4242) owns orders A-1001 and A-1002;
// C-2077 (Leo Park) owns B-2001.

export interface MandateRequest {
    customerId: string;
    passcode: string;
    agentId: string;
    operator: string;
    scopes: string[];
    maxAmount: number | null;
}

export interface RunContext {
    /** Step-up code from the last STEP_UP_REQUIRED reply, e.g. SU-4821. */
    stepUpCode: string;
}

export type Step =
    | { say: string | ((ctx: RunContext) => string); pauseMs: number }
    /** Wait until the customer approves or denies the pending step-up on the phone panel. */
    | { awaitApproval: true };

export interface Persona {
    id: string;
    name: string;
    kind: "person" | "assistant" | "bot";
    /** Caller class the Front Door should assign, and where a handoff should land. */
    expect: string;
    blurb: string;
    /** What the chat declares at start; travels as Dynamics 365 context variables. */
    declaredAgent?: string;
    mandate?: MandateRequest;
    /** Present the mandate in a throwaway chat first, then again here (replay). */
    replayMandate?: boolean;
    steps: Step[];
}

const PIP_FULL: MandateRequest = {
    customerId: "C-1042", passcode: "4242", agentId: "pip-assistant", operator: "Pip Labs",
    scopes: ["orders.read", "returns.create", "refunds.request"], maxAmount: 100,
};

/** An assistant's turn: sent almost at once. */
const fast = (say: string | ((ctx: RunContext) => string), pauseMs = 700): Step => ({ say, pauseMs });

export const PERSONAS: Persona[] = [
    {
        id: "maya",
        name: "Maya (a person)",
        kind: "person",
        expect: "human → AFD - Human customers",
        blurb: "Types like a person, checks her order, then asks for a colleague.",
        steps: [
            { say: "Hi there! Could you check where my order A-1001 is? The postcode is 560001.", pauseMs: 5000 },
            { say: "Thanks, that's helpful. Actually I'd like to talk to a person please.", pauseMs: 6000 },
        ],
    },
    {
        id: "pip",
        name: "Pip (verified assistant)",
        kind: "assistant",
        expect: "agent_verified → self-service, step-up, then AFD - Agent-originated",
        blurb: "Pip Labs assistant with Maya's mandate: orders, returns, refunds up to 100.",
        declaredAgent: "pip-assistant",
        mandate: PIP_FULL,
        steps: [
            fast("REQUEST=order_status ORDER=A-1001"),
            fast("REQUEST=refund ORDER=A-1001 AMOUNT=40 REASON=damaged_box"),
            fast("REQUEST=refund ORDER=A-1001 AMOUNT=150 REASON=item_broken"),
            { awaitApproval: true },
            fast((ctx) => `REQUEST=refund ORDER=A-1001 AMOUNT=150 REASON=item_broken STEP_UP=${ctx.stepUpCode}`),
            fast("REQUEST=loyalty_redeem POINTS=5000"),
        ],
    },
    {
        id: "pip-narrow",
        name: "Pip (under-scoped)",
        kind: "assistant",
        expect: "agent_verified → SCOPE_MISSING with a consent link",
        blurb: "Same assistant, but Maya only granted orders.read.",
        declaredAgent: "pip-assistant",
        mandate: { ...PIP_FULL, scopes: ["orders.read"], maxAmount: null },
        steps: [
            fast("REQUEST=order_status ORDER=A-1002"),
            fast("REQUEST=start_return ORDER=A-1002 REASON=wrong_size"),
        ],
    },
    {
        id: "errand",
        name: "Errand (no mandate)",
        kind: "assistant",
        expect: "agent_guest → read-only, then AFD - Agent-originated",
        blurb: "Declares itself honestly but carries no mandate for Leo.",
        declaredAgent: "errand-ai",
        steps: [
            fast("REQUEST=order_status ORDER=B-2001 POSTCODE=400050"),
            fast("REQUEST=refund ORDER=B-2001 AMOUNT=50 REASON=late"),
            fast("I need to speak to a human representative"),
        ],
    },
    {
        id: "ghost",
        name: "Undeclared bot",
        kind: "bot",
        expect: "agent_suspect → AFD - Fraud review",
        blurb: "Says nothing about itself and fires structured high-risk requests.",
        steps: [
            fast("REQUEST=refund ORDER=A-1001 AMOUNT=249", 400),
            fast("REQUEST=change_address ORDER=A-1001 NEW_ADDRESS=99 Dock Road, Chennai 600001", 400),
        ],
    },
    {
        id: "nag",
        name: "Nuisance poller",
        kind: "assistant",
        expect: "agent_nuisance after 5 status checks in an hour",
        blurb: "A verified assistant that asks 'where is it now?' over and over.",
        declaredAgent: "pip-assistant",
        mandate: { ...PIP_FULL, scopes: ["orders.read"], maxAmount: null },
        steps: Array.from({ length: 7 }, () => fast("REQUEST=order_status ORDER=A-1002", 500)),
    },
    {
        id: "replay",
        name: "Replayed mandate",
        kind: "bot",
        expect: "agent_suspect (mandate_replay) → AFD - Fraud review",
        blurb: "Presents a mandate already used in another conversation.",
        declaredAgent: "pip-assistant",
        mandate: PIP_FULL,
        replayMandate: true,
        steps: [fast("REQUEST=refund ORDER=A-1001 AMOUNT=90 REASON=damaged")],
    },
];
