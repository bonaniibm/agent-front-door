/** Who is on the other end of the conversation. */
export type CallerClass = "human" | "agent_verified" | "agent_guest" | "agent_suspect" | "agent_nuisance";

/** What the Front Door decided for one requested action. */
export type Decision = "allow" | "step_up" | "deny" | "handoff";

export type RiskTier = "low" | "medium" | "high" | "critical";

/** One row of the admin-editable intent policy (Dataverse table afd_intentpolicy). */
export interface IntentPolicy {
    intent: string;
    riskTier: RiskTier;
    /** A declared agent without a mandate may do this (read-only intents only). */
    guestAllowed: boolean;
    /** Mandate scope a verified agent needs, e.g. "refunds.request". Empty = none needed. */
    scope: string;
    /** Step up to the real customer when the amount is above this (verified agents). Null = never on amount. */
    stepUpOverAmount: number | null;
    /** Always step up to the real customer for agents, whatever the amount. */
    alwaysStepUp: boolean;
    /** Never allowed for AI agents, even with a mandate (a human callback is offered instead). */
    agentsDenied: boolean;
    /** Max requests per hour for one agent + customer. Null = unlimited. */
    rateLimitPerHour: number | null;
}

export type OperatorTrust = "trusted" | "unknown" | "blocked";

/** Known personal-agent operators (Dataverse table afd_agentoperator). */
export interface AgentOperator {
    operator: string;
    trust: OperatorTrust;
    note?: string;
}

/** Claims of a verified delegation mandate. */
export interface MandateClaims {
    jti: string;
    customerId: string;
    agentId: string;
    operator: string;
    scopes: string[];
    maxAmount: number | null;
    expiresAt: string;
}

/** Server-side state of a conversation, written by /classify, read by /act. */
export interface Session {
    conversationId: string;
    callerClass: CallerClass;
    reasons: string[];
    agentId: string;
    operator: string;
    customerId: string;
    scopes: string[];
    maxAmount: number | null;
    jti: string;
    automationScore: number;
    createdAt: string;
}

export interface Order {
    orderNumber: string;
    customerId: string;
    customerName: string;
    postcode: string;
    status: string;
    eta: string;
    total: number;
    address: string;
    refunded: number;
}

export type StepUpStatus = "pending" | "approved" | "denied" | "used" | "expired";

export interface StepUp {
    code: string;
    conversationId: string;
    customerId: string;
    agentId: string;
    operator: string;
    intent: string;
    amount: number | null;
    detail: string;
    status: StepUpStatus;
    createdAt: string;
    expiresAt: string;
}

export type LedgerEvent = "classify" | "act" | "stepup";

/** One audit row (Dataverse table afd_ledger). Every decision is written here. */
export interface LedgerEntry {
    at: string;
    event: LedgerEvent;
    conversationId: string;
    callerClass: CallerClass;
    intent: string;
    decision: Decision | "";
    reasons: string[];
    agentId: string;
    operator: string;
    customerId: string;
    amount: number | null;
    jti: string;
    stepUpCode: string;
    automationScore: number;
    utterance: string;
}

/** Demo customer. The passcode stands in for the customer's real sign-in (OAuth) on the consent page and phone panel. */
export interface Customer {
    customerId: string;
    name: string;
    passcode: string;
}

/** Storage the Front Door needs. Implemented in memory (tests, local) and on Dataverse. */
export interface Store {
    customers(): Promise<Customer[]>;
    policies(): Promise<IntentPolicy[]>;
    operators(): Promise<AgentOperator[]>;
    getOrder(orderNumber: string): Promise<Order | undefined>;
    updateOrder(order: Order): Promise<void>;
    getSession(conversationId: string): Promise<Session | undefined>;
    putSession(session: Session): Promise<void>;
    /** Conversation id that first presented this mandate (replay protection). */
    mandateBinding(jti: string): Promise<string | undefined>;
    bindMandate(jti: string, conversationId: string): Promise<void>;
    getStepUp(code: string): Promise<StepUp | undefined>;
    putStepUp(stepUp: StepUp): Promise<void>;
    pendingStepUps(customerId: string): Promise<StepUp[]>;
    append(entry: LedgerEntry): Promise<void>;
    /** Ledger rows since a time, newest first (bounded). */
    ledger(sinceIso: string, limit: number): Promise<LedgerEntry[]>;
    /** Count of "act" rows for one agent + customer + intent since a time. */
    countActs(agentId: string, customerId: string, intent: string, sinceIso: string): Promise<number>;
    /** "act" rows of one conversation, oldest first. */
    conversationActs(conversationId: string): Promise<LedgerEntry[]>;
}
