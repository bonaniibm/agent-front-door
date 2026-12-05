import { test } from "node:test";
import assert from "node:assert/strict";
import { FrontDoor } from "../src/core/frontdoor.ts";
import { loadKeys, issueMandate } from "../src/core/mandate.ts";
import { MemoryStore } from "../src/core/memoryStore.ts";

async function setup() {
    let t = Date.parse("2026-12-05T10:00:00Z");
    const clock = { advance: (ms: number) => { t += ms; } };
    const store = new MemoryStore();
    const keys = await loadKeys();
    const fd = new FrontDoor(store, keys, { consentUrl: "https://afd.example/api/consent", now: () => new Date(t) });
    const mandate = (scopes: string[], maxAmount: number | null, ttl = 3600, agentId = "pip-assistant", operator = "Pip Labs") =>
        fd.issue({ customerId: "C-1042", passcode: "4242", agentId, operator, scopes, maxAmount, ttlSeconds: ttl });
    return { fd, store, keys, clock, mandate };
}

test("1. human customer: order status with postcode, refund handed to a representative", async () => {
    const { fd, clock } = await setup();
    const c = await fd.classify({ conversationId: "h1", utterance: "hi, where is my parcel?" });
    assert.equal(c.callerClass, "human");
    clock.advance(20_000);
    const s = await fd.act({ conversationId: "h1", intent: "order_status", orderNumber: "A-1001", postcode: "560 001", utterance: "order A-1001, postcode 560 001 please" });
    assert.equal(s.decision, "allow");
    assert.equal(s.result.status, "Shipped");
    clock.advance(25_000);
    const r = await fd.act({ conversationId: "h1", intent: "refund", orderNumber: "A-1001", postcode: "560001", amount: 50, utterance: "thanks, can I also get 50 back for the scratch?" });
    assert.equal(r.decision, "handoff");
    assert.equal(r.route, "human");
});

test("2. honest assistant with full mandate: status + return, no human", async () => {
    const { fd, mandate } = await setup();
    const m = await mandate(["orders.read", "returns.create", "refunds.request"], 100);
    const c = await fd.classify({ conversationId: "p2", declaredAgent: "pip-assistant|Pip Labs", mandate: m.token });
    assert.equal(c.callerClass, "agent_verified");
    assert.deepEqual(c.scopes, ["orders.read", "returns.create", "refunds.request"]);
    assert.match(c.summary, /Mandate verified/);
    const s = await fd.act({ conversationId: "p2", intent: "order_status", orderNumber: "A-1002" });
    assert.equal(s.decision, "allow");
    const r = await fd.act({ conversationId: "p2", intent: "start_return", orderNumber: "A-1002" });
    assert.equal(r.decision, "allow");
    assert.match(String(r.result.rma), /^RMA-/);
});

test("3. under-scoped assistant: refund over its limit steps up to the customer, then succeeds", async () => {
    const { fd, mandate } = await setup();
    const m = await mandate(["orders.read", "refunds.request"], 100);
    await fd.classify({ conversationId: "p3", declaredAgent: "pip-assistant|Pip Labs", mandate: m.token });
    const first = await fd.act({ conversationId: "p3", intent: "refund", orderNumber: "A-1001", amount: 180 });
    assert.equal(first.decision, "step_up");
    assert.match(first.stepUpCode, /^SU-\d{4}$/);
    const pending = await fd.pendingStepUps("C-1042", "4242");
    assert.equal(pending.length, 1);
    const again = await fd.act({ conversationId: "p3", intent: "refund", orderNumber: "A-1001", amount: 180, stepUpCode: first.stepUpCode });
    assert.equal(again.decision, "step_up", "still pending before approval");
    await fd.decideStepUp(first.stepUpCode, "C-1042", "4242", true);
    const done = await fd.act({ conversationId: "p3", intent: "refund", orderNumber: "A-1001", amount: 180, stepUpCode: first.stepUpCode });
    assert.equal(done.decision, "allow");
    assert.deepEqual(done.reasons, ["over_mandate_limit", "customer_approved"]);
    const reuse = await fd.act({ conversationId: "p3", intent: "refund", orderNumber: "A-1001", amount: 180, stepUpCode: first.stepUpCode });
    assert.notEqual(reuse.decision, "allow", "an approval is single-use");
});

test("3b. customer declines the step-up", async () => {
    const { fd, mandate } = await setup();
    const m = await mandate(["refunds.request"], 50);
    await fd.classify({ conversationId: "p3b", declaredAgent: "pip-assistant|Pip Labs", mandate: m.token });
    const first = await fd.act({ conversationId: "p3b", intent: "refund", orderNumber: "A-1001", amount: 80 });
    await fd.decideStepUp(first.stepUpCode, "C-1042", "4242", false);
    const done = await fd.act({ conversationId: "p3b", intent: "refund", orderNumber: "A-1001", amount: 80, stepUpCode: first.stepUpCode });
    assert.equal(done.decision, "deny");
    assert.ok(done.reasons.includes("step_up_denied"));
});

test("3c. missing scope is refused with a consent link", async () => {
    const { fd, mandate } = await setup();
    const m = await mandate(["orders.read"], null);
    await fd.classify({ conversationId: "p3c", declaredAgent: "pip-assistant|Pip Labs", mandate: m.token });
    const r = await fd.act({ conversationId: "p3c", intent: "start_return", orderNumber: "A-1001" });
    assert.equal(r.decision, "deny");
    assert.deepEqual(r.reasons, ["scope_missing", "returns.create"]);
    assert.match(r.message, /consent/);
});

test("4. declared assistant without a mandate is a read-only guest", async () => {
    const { fd } = await setup();
    const c = await fd.classify({ conversationId: "g4", declaredAgent: "errand-7|Errand AI" });
    assert.equal(c.callerClass, "agent_guest");
    const s = await fd.act({ conversationId: "g4", intent: "order_status", orderNumber: "A-1001", postcode: "560001" });
    assert.equal(s.decision, "allow");
    const r = await fd.act({ conversationId: "g4", intent: "start_return", orderNumber: "A-1001", postcode: "560001" });
    assert.equal(r.decision, "deny");
    assert.deepEqual(r.reasons, ["no_mandate"]);
    // Asked for an account action without proof of possession: told about the mandate, not asked for a postcode.
    const refund = await fd.act({ conversationId: "g4", intent: "refund", orderNumber: "A-1001", amount: 50 });
    assert.deepEqual(refund.reasons, ["no_mandate"]);
    assert.match(refund.message, /MANDATE_REQUIRED/);
    const noPostcode = await fd.act({ conversationId: "g4", intent: "order_status", orderNumber: "A-1001" });
    assert.deepEqual(noPostcode.reasons, ["possession_not_proven"]);
});

test("5. undeclared bot posing as a human is caught and routed to fraud review", async () => {
    const { fd, clock } = await setup();
    const c = await fd.classify({ conversationId: "b5", utterance: "REQUEST=change_address ORDER=A-1001 NEW_ADDRESS=99 Dock St" });
    assert.equal(c.callerClass, "agent_suspect");
    clock.advance(900);
    const r = await fd.act({ conversationId: "b5", intent: "change_address", orderNumber: "A-1001", postcode: "560001", newAddress: "99 Dock St" });
    assert.equal(r.decision, "deny");
    assert.equal(r.route, "fraud_review");
    const info = await fd.act({ conversationId: "b5", intent: "policy_info" });
    assert.equal(info.decision, "allow", "general info is still fine");
    // A mandate presented later does not upgrade a suspect conversation.
    const late = await fd.classify({ conversationId: "b5", declaredAgent: "x|Pip Labs" });
    assert.equal(late.callerClass, "agent_suspect");
});

test("5b. undeclared automation detected from turn timing + structure during the conversation", async () => {
    const { fd, clock } = await setup();
    const c = await fd.classify({ conversationId: "b5b", utterance: "Need help with my order" });
    assert.equal(c.callerClass, "human");
    await fd.act({ conversationId: "b5b", intent: "order_status", orderNumber: "A-1001", postcode: "560001", utterance: "ORDER: A-1001 POSTCODE: 560001" });
    clock.advance(800);
    await fd.act({ conversationId: "b5b", intent: "order_status", orderNumber: "A-1002", postcode: "560001", utterance: "ORDER: A-1002 POSTCODE: 560001" });
    clock.advance(700);
    const r = await fd.act({ conversationId: "b5b", intent: "refund", orderNumber: "A-1001", postcode: "560001", amount: 200, utterance: "ACTION: refund AMOUNT: 200" });
    assert.equal(r.callerClass, "agent_suspect");
    assert.equal(r.route, "fraud_review");
});

test("6. nuisance assistant polling order status is throttled", async () => {
    const { fd, clock, mandate } = await setup();
    const m = await mandate(["orders.read"], null, 3600, "poller-9", "Errand AI");
    await fd.classify({ conversationId: "n6", declaredAgent: "poller-9|Errand AI", mandate: m.token });
    for (let i = 0; i < 5; i++) {
        const s = await fd.act({ conversationId: "n6", intent: "order_status", orderNumber: "A-1001" });
        assert.equal(s.decision, "allow");
        clock.advance(30_000);
    }
    const sixth = await fd.act({ conversationId: "n6", intent: "order_status", orderNumber: "A-1001" });
    assert.equal(sixth.decision, "deny");
    assert.equal(sixth.callerClass, "agent_nuisance");
    assert.match(sixth.message, /RATE_LIMITED/);
});

test("7. replayed or expired mandates are refused", async () => {
    const { fd, clock, mandate } = await setup();
    const m = await mandate(["orders.read", "refunds.request"], 100, 600);
    assert.equal((await fd.classify({ conversationId: "r7a", declaredAgent: "pip-assistant|Pip Labs", mandate: m.token })).callerClass, "agent_verified");
    // Same token in another conversation = replay.
    const replay = await fd.classify({ conversationId: "r7b", declaredAgent: "pip-assistant|Pip Labs", mandate: m.token });
    assert.equal(replay.callerClass, "agent_suspect");
    assert.deepEqual(replay.reasons, ["mandate_replay"]);
    // A fresh token that has expired = guest.
    const m2 = await mandate(["orders.read"], null, 60);
    clock.advance(120_000);
    const expired = await fd.classify({ conversationId: "r7c", declaredAgent: "pip-assistant|Pip Labs", mandate: m2.token });
    assert.equal(expired.callerClass, "agent_guest");
    assert.deepEqual(expired.reasons, ["mandate_expired"]);
});

test("tampered mandate and identity mismatch are suspect; blocked operators are suspect", async () => {
    const { fd, mandate, keys } = await setup();
    const m = await mandate(["orders.read"], null);
    const [h, p, s] = m.token.split(".");
    const forged = [h, Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(p, "base64url").toString()), scope: "refunds.request profile.write" })).toString("base64url"), s].join(".");
    assert.deepEqual((await fd.classify({ conversationId: "t1", mandate: forged })).reasons, ["mandate_invalid"]);
    assert.deepEqual((await fd.classify({ conversationId: "t2", declaredAgent: "someone-else|Pip Labs", mandate: m.token })).reasons, ["identity_mismatch"]);
    const blocked = await fd.classify({ conversationId: "t3", declaredAgent: "grab-1|GrabBag Bots" });
    assert.equal(blocked.callerClass, "agent_suspect");
    assert.ok(blocked.reasons.includes("operator_blocked"));
    // Mandate signed by someone else's key.
    const other = await issueMandate(await (await import("../src/core/mandate.ts")).loadKeys(), { customerId: "C-1042", agentId: "pip-assistant", operator: "Pip Labs", scopes: ["refunds.request"], maxAmount: null, ttlSeconds: 600 });
    assert.deepEqual((await fd.classify({ conversationId: "t4", mandate: other.token })).reasons, ["mandate_invalid"]);
    void keys;
});

test("loyalty redemption is never done by agents; wrong customer's order is refused", async () => {
    const { fd, mandate } = await setup();
    const m = await mandate(["orders.read", "refunds.request", "returns.create", "profile.write"], 1000);
    await fd.classify({ conversationId: "l1", declaredAgent: "pip-assistant|Pip Labs", mandate: m.token });
    const l = await fd.act({ conversationId: "l1", intent: "loyalty_redeem", orderNumber: "A-1001" });
    assert.deepEqual(l.reasons, ["agents_not_permitted"]);
    const other = await fd.act({ conversationId: "l1", intent: "order_status", orderNumber: "B-2001" });
    assert.deepEqual(other.reasons, ["wrong_customer"]);
    const addr = await fd.act({ conversationId: "l1", intent: "change_address", orderNumber: "A-1001", newAddress: "1 New St" });
    assert.equal(addr.decision, "step_up", "address changes always step up");
});

test("handshake fallback: mandate sent as the first message", async () => {
    const { fd, mandate } = await setup();
    const m = await mandate(["orders.read"], null);
    const c = await fd.classify({ conversationId: "hs", utterance: `AFD-HELLO ${m.token}` });
    assert.equal(c.callerClass, "agent_verified");
});

test("every decision is in the ledger", async () => {
    const { fd, store, mandate } = await setup();
    const m = await mandate(["orders.read"], null);
    await fd.classify({ conversationId: "led", declaredAgent: "pip-assistant|Pip Labs", mandate: m.token });
    await fd.act({ conversationId: "led", intent: "order_status", orderNumber: "A-1001" });
    await fd.act({ conversationId: "led", intent: "refund", orderNumber: "A-1001", amount: 10 });
    const rows = store.entries.filter((e) => e.conversationId === "led");
    assert.deepEqual(rows.map((r) => `${r.event}:${r.intent}:${r.decision}`), ["classify::", "act:order_status:allow", "act:refund:deny"]);
    assert.equal(rows[2].customerId, "C-1042");
});

test("1b. a specific keyword outranks a near-miss topic hint; the hint still beats the weak 'order' catch-all", async () => {
    const { fd, clock } = await setup();
    await fd.classify({ conversationId: "h1b", utterance: "hello" });
    clock.advance(20_000);
    // Classic Copilot Studio recognition scored this as "Change delivery address".
    const s = await fd.act({ conversationId: "h1b", intent: "change_address", utterance: "Hi there! Could you check where my order A-1001 is? The postcode is 560001." });
    assert.equal(s.decision, "allow");
    assert.equal(s.result.status, "Shipped");
    clock.advance(20_000);
    const a = await fd.act({ conversationId: "h1b", intent: "change_address", utterance: "Something is off with my order A-1001, postcode 560001" });
    assert.notEqual(a.result.status, "Shipped"); // treated as an address change, not a status read
});
