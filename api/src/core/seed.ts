import type { AgentOperator, Customer, IntentPolicy, Order } from "./types.ts";

/** Default intent policy. Seeded into Dataverse; admins change it there without redeploying anything. */
export const POLICIES: IntentPolicy[] = [
    { intent: "policy_info", riskTier: "low", guestAllowed: true, scope: "", stepUpOverAmount: null, alwaysStepUp: false, agentsDenied: false, rateLimitPerHour: null },
    { intent: "order_status", riskTier: "low", guestAllowed: true, scope: "orders.read", stepUpOverAmount: null, alwaysStepUp: false, agentsDenied: false, rateLimitPerHour: 5 },
    { intent: "start_return", riskTier: "medium", guestAllowed: false, scope: "returns.create", stepUpOverAmount: null, alwaysStepUp: false, agentsDenied: false, rateLimitPerHour: 10 },
    { intent: "refund", riskTier: "high", guestAllowed: false, scope: "refunds.request", stepUpOverAmount: 100, alwaysStepUp: false, agentsDenied: false, rateLimitPerHour: 5 },
    { intent: "change_address", riskTier: "high", guestAllowed: false, scope: "profile.write", stepUpOverAmount: null, alwaysStepUp: true, agentsDenied: false, rateLimitPerHour: 3 },
    { intent: "loyalty_redeem", riskTier: "critical", guestAllowed: false, scope: "", stepUpOverAmount: null, alwaysStepUp: false, agentsDenied: true, rateLimitPerHour: null },
];

/** Fictional personal-agent operators for the demo. */
export const OPERATORS: AgentOperator[] = [
    { operator: "Pip Labs", trust: "trusted", note: "Declares itself, carries mandates." },
    { operator: "Errand AI", trust: "unknown", note: "Declares itself; mandates optional." },
    { operator: "GrabBag Bots", trust: "blocked", note: "Blocked after refund abuse (demo)." },
];

/** Demo customers. Passcodes stand in for the customer's real sign-in on the consent page / phone panel. */
export const CUSTOMERS: Customer[] = [
    { customerId: "C-1042", name: "Maya Rao", passcode: "4242" },
    { customerId: "C-2077", name: "Leo Park", passcode: "7777" },
];

export const ORDERS: Order[] = [
    { orderNumber: "A-1001", customerId: "C-1042", customerName: "Maya Rao", postcode: "560001", status: "Shipped", eta: "2026-12-09", total: 249.0, address: "12 MG Road, Bengaluru 560001", refunded: 0 },
    { orderNumber: "A-1002", customerId: "C-1042", customerName: "Maya Rao", postcode: "560001", status: "Delivered", eta: "2026-12-02", total: 89.5, address: "12 MG Road, Bengaluru 560001", refunded: 0 },
    { orderNumber: "B-2001", customerId: "C-2077", customerName: "Leo Park", postcode: "400050", status: "Processing", eta: "2026-12-12", total: 1299.0, address: "7 Hill Road, Mumbai 400050", refunded: 0 },
];
