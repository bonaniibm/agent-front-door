import { CUSTOMERS, OPERATORS, ORDERS, POLICIES } from "./seed.ts";
import type { AgentOperator, Customer, IntentPolicy, LedgerEntry, Order, Session, StepUp, Store } from "./types.ts";

/** In-memory store for tests and local runs (state is lost on restart). */
export class MemoryStore implements Store {
    readonly orders = new Map<string, Order>(ORDERS.map((o) => [o.orderNumber, { ...o }]));
    readonly sessions = new Map<string, Session>();
    readonly bindings = new Map<string, string>();
    readonly stepUps = new Map<string, StepUp>();
    readonly entries: LedgerEntry[] = [];
    policyRows: IntentPolicy[] = POLICIES.map((p) => ({ ...p }));
    operatorRows: AgentOperator[] = OPERATORS.map((o) => ({ ...o }));
    customerRows: Customer[] = CUSTOMERS.map((c) => ({ ...c }));

    async customers() { return this.customerRows; }
    async policies() { return this.policyRows; }
    async operators() { return this.operatorRows; }
    async getOrder(n: string) { const o = this.orders.get(n); return o ? { ...o } : undefined; }
    async updateOrder(o: Order) { this.orders.set(o.orderNumber, { ...o }); }
    async getSession(id: string) { const s = this.sessions.get(id); return s ? structuredClone(s) : undefined; }
    async putSession(s: Session) { this.sessions.set(s.conversationId, structuredClone(s)); }
    async mandateBinding(jti: string) { return this.bindings.get(jti); }
    async bindMandate(jti: string, id: string) { this.bindings.set(jti, id); }
    async getStepUp(code: string) { const s = this.stepUps.get(code); return s ? { ...s } : undefined; }
    async putStepUp(s: StepUp) { this.stepUps.set(s.code, { ...s }); }
    async pendingStepUps(customerId: string) { return [...this.stepUps.values()].filter((s) => s.customerId === customerId && s.status === "pending"); }
    async append(e: LedgerEntry) { this.entries.push(structuredClone(e)); }
    async ledger(since: string, limit: number) { return this.entries.filter((e) => e.at >= since).reverse().slice(0, limit); }
    async countActs(agentId: string, customerId: string, intent: string, since: string) {
        return this.entries.filter((e) => e.event === "act" && e.agentId === agentId && e.customerId === customerId && e.intent === intent && e.at >= since).length;
    }
    async conversationActs(id: string) { return this.entries.filter((e) => e.event === "act" && e.conversationId === id); }
}
