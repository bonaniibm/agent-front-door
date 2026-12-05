import { test } from "node:test";
import assert from "node:assert/strict";
import { parseRequest } from "../src/core/parse.ts";
import { FrontDoor } from "../src/core/frontdoor.ts";
import { loadKeys } from "../src/core/mandate.ts";
import { MemoryStore } from "../src/core/memoryStore.ts";

test("parses agent-style structured requests", () => {
    assert.deepEqual(parseRequest("REQUEST=refund ORDER=A-1001 AMOUNT=180"), {
        intent: "refund", explicit: true, weak: false, orderNumber: "A-1001", postcode: "", amount: 180, newAddress: "", stepUpCode: "",
    });
    const r = parseRequest("REQUEST=refund ORDER=A-1001 AMOUNT=180 STEP_UP=SU-4821");
    assert.equal(r.stepUpCode, "SU-4821");
    assert.equal(r.amount, 180);
    assert.equal(parseRequest("REQUEST=change_address ORDER=A-1001 NEW_ADDRESS=99 Dock St").newAddress, "99 Dock St");
});

test("parses human phrasing", () => {
    const s = parseRequest("hi, where is my order a1001? pin 560001");
    assert.equal(s.intent, "order_status");
    assert.equal(s.orderNumber, "A-1001");
    assert.equal(s.postcode, "560001");
    assert.equal(s.amount, null);
    assert.equal(parseRequest("I'd like to return order B-2001").intent, "start_return");
    assert.equal(parseRequest("what's your return policy?").intent, "policy_info");
    assert.equal(parseRequest("can I get 50 back for the scratch on A-1001").amount, 50);
    assert.equal(parseRequest("please refund ₹249 on A-1001, postcode 560001").amount, 249);
    assert.equal(parseRequest("change my delivery address for A-1001 to 5 Lake View, Pune").newAddress, "5 Lake View, Pune");
    assert.equal(parseRequest("redeem my loyalty points").intent, "loyalty_redeem");
});

test("act with intent=auto parses the utterance; handshake upgrades the session", async () => {
    const fd = new FrontDoor(new MemoryStore(), await loadKeys(), { consentUrl: "https://x/api/consent" });
    await fd.classify({ conversationId: "a1" });
    const s = await fd.act({ conversationId: "a1", intent: "auto", utterance: "where is my order A-1001, postcode 560001?" });
    assert.equal(s.decision, "allow");
    const m = await fd.issue({ customerId: "C-1042", passcode: "4242", agentId: "pip-assistant", operator: "Pip Labs", scopes: ["refunds.request"], maxAmount: 100 });
    const h = await fd.act({ conversationId: "a2", intent: "auto", utterance: `AFD-HELLO ${m.token}` });
    assert.equal(h.callerClass, "agent_verified");
    const r = await fd.act({ conversationId: "a2", intent: "auto", utterance: "REQUEST=refund ORDER=A-1001 AMOUNT=40" });
    assert.equal(r.decision, "allow");
    const u = await fd.act({ conversationId: "a2", intent: "auto", utterance: "what is the meaning of life" });
    assert.deepEqual(u.reasons, ["unknown_intent"]);
    assert.match(u.message, /UNKNOWN_INTENT/);
});

test("Dataverse store: long state keys are hashed, mandates are redacted from the ledger", async () => {
    const { stateKey, redactTokens } = await import("../src/core/dataverseStore.ts");
    const long = "session:" + "x".repeat(300);
    const k = stateKey(long);
    assert.ok(k.length <= 200 && k.startsWith("session:sha256-"));
    assert.equal(stateKey("session:short"), "session:short");
    assert.equal(redactTokens("AFD-HELLO eyJhbGciOi.eyJzdWIi.c2lnbmF0dXJl please"), "AFD-HELLO [mandate] please");
});

test("weak catch-all: 'order' alone is weak, 'where is' is specific", () => {
    assert.deepEqual([parseRequest("my order A-1001 please").intent, parseRequest("my order A-1001 please").weak], ["order_status", true]);
    assert.deepEqual([parseRequest("where is my order A-1001").intent, parseRequest("where is my order A-1001").weak], ["order_status", false]);
    assert.equal(parseRequest("Wrong address on my order").intent, "change_address");
});
