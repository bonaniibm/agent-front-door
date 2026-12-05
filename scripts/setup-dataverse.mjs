#!/usr/bin/env node
/**
 * Creates the Dataverse side of Agent Front Door. Safe to re-run.
 *   - publisher "agentfrontdoor" (prefix afd) and unmanaged solution "AgentFrontDoor"
 *   - tables: afd_intentpolicy, afd_agentoperator, afd_democustomer, afd_demoorder, afd_ledger, afd_state
 *   - seed rows (policy, operators, demo customers, demo orders) from api/src/core/seed.ts
 *   - security role "Agent Front Door API" (org-wide CRUD on the six tables only)
 *   - with --app-id <client id>: the application user for the Front Door API, with that role + Basic User
 *
 * Usage:
 *   node scripts/setup-dataverse.mjs --url https://<org>.crm.dynamics.com [--tenant <tenant id>] [--app-id <guid>] [--reseed]
 *
 * Needs Node 22.18+ (imports the TypeScript seed file directly).
 */
import { args, client, label } from "./lib/dataverse.mjs";
import { CUSTOMERS, OPERATORS, ORDERS, POLICIES } from "../api/src/core/seed.ts";

const a = args();
if (!a.url) {
    console.error("Usage: node scripts/setup-dataverse.mjs --url https://<org>.crm.dynamics.com [--tenant <id>] [--app-id <guid>] [--reseed]");
    process.exit(1);
}
const { call, list } = client(a.url, a.tenant);
const SOLUTION = "AgentFrontDoor";
const inSolution = { "MSCRM.SolutionUniqueName": SOLUTION };

// ---------------------------------------------------------------- column builders
const base = (type, schema, display, description) => ({
    "@odata.type": `Microsoft.Dynamics.CRM.${type}`,
    SchemaName: schema, DisplayName: label(display), Description: label(description ?? display), RequiredLevel: { Value: "None" },
});
const text = (schema, display, max, d) => ({ ...base("StringAttributeMetadata", schema, display, d), MaxLength: max, FormatName: { Value: "Text" } });
const memo = (schema, display, max, d) => ({ ...base("MemoAttributeMetadata", schema, display, d), MaxLength: max, Format: "TextArea" });
const whole = (schema, display, d) => ({ ...base("IntegerAttributeMetadata", schema, display, d), MinValue: 0, MaxValue: 1_000_000, Format: "None" });
const dec = (schema, display, d) => ({ ...base("DecimalAttributeMetadata", schema, display, d), MinValue: -100_000_000, MaxValue: 100_000_000, Precision: 2 });
const yesNo = (schema, display, d) => ({
    ...base("BooleanAttributeMetadata", schema, display, d), DefaultValue: false,
    OptionSet: { TrueOption: { Value: 1, Label: label("Yes") }, FalseOption: { Value: 0, Label: label("No") } },
});

const TABLES = [
    {
        schema: "afd_IntentPolicy", display: "Intent policy", plural: "Intent policies",
        description: "What an AI agent may do per intent. Edit here; the Front Door picks changes up within 30 seconds.",
        primary: text("afd_Name", "Intent", 60),
        columns: [
            text("afd_RiskTier", "Risk tier", 20, "low, medium, high or critical"),
            yesNo("afd_GuestAllowed", "Guest allowed", "A declared agent without a mandate may do this."),
            text("afd_Scope", "Mandate scope", 60, "Scope a verified agent needs, e.g. refunds.request"),
            dec("afd_StepUpOverAmount", "Step up over amount", "Ask the real customer when the amount is above this (if the mandate sets no limit)."),
            yesNo("afd_AlwaysStepUp", "Always step up", "Always ask the real customer for AI agents."),
            yesNo("afd_AgentsDenied", "Denied for AI agents", "Never done by AI agents; offer a human callback."),
            whole("afd_RateLimitPerHour", "Rate limit per hour", "Max requests per hour for one agent and customer."),
        ],
    },
    {
        schema: "afd_AgentOperator", display: "Agent operator", plural: "Agent operators",
        description: "Companies that run personal AI agents, and how much we trust them.",
        primary: text("afd_Name", "Operator", 100),
        columns: [text("afd_Trust", "Trust", 20, "trusted, unknown or blocked"), text("afd_Note", "Note", 400)],
    },
    {
        schema: "afd_DemoCustomer", display: "Demo customer", plural: "Demo customers",
        description: "Demo customers. The passcode stands in for a real sign-in.",
        primary: text("afd_Name", "Name", 100),
        columns: [text("afd_CustomerId", "Customer id", 20), text("afd_Passcode", "Passcode", 20)],
    },
    {
        schema: "afd_DemoOrder", display: "Demo order", plural: "Demo orders",
        description: "Demo orders the Front Door agent can look up and change.",
        primary: text("afd_Name", "Order number", 20),
        columns: [
            text("afd_CustomerId", "Customer id", 20), text("afd_CustomerName", "Customer name", 100), text("afd_Postcode", "Postcode", 20),
            text("afd_Status", "Status", 40), text("afd_Eta", "ETA", 20), dec("afd_Total", "Total"), text("afd_Address", "Delivery address", 300),
            dec("afd_Refunded", "Refunded"),
        ],
    },
    {
        schema: "afd_Ledger", display: "Front Door ledger", plural: "Front Door ledger",
        description: "One row per Front Door decision: who was calling, what they asked, what was decided and why.",
        primary: text("afd_Name", "Summary", 100),
        columns: [
            text("afd_At", "At (UTC)", 30), text("afd_Event", "Event", 20), text("afd_ConversationId", "Conversation id", 400, "Contact Center conversation ids can be long"),
            text("afd_CallerClass", "Caller class", 30), text("afd_Intent", "Intent", 60), text("afd_Decision", "Decision", 20),
            text("afd_Reasons", "Reasons", 400), text("afd_AgentId", "Agent id", 100), text("afd_Operator", "Operator", 100),
            text("afd_CustomerId", "Customer id", 20), dec("afd_Amount", "Amount"), text("afd_Jti", "Mandate id (jti)", 60),
            text("afd_StepUpCode", "Step-up code", 20), dec("afd_AutomationScore", "Automation score"), memo("afd_Utterance", "Utterance", 2000),
        ],
    },
    {
        schema: "afd_State", display: "Front Door state", plural: "Front Door state",
        description: "Internal key/value state: sessions, mandate bindings, step-up requests.",
        primary: text("afd_Name", "Key", 200),
        columns: [memo("afd_Value", "Value", 10000), text("afd_Tag", "Tag", 100)],
    },
];

// ---------------------------------------------------------------- publisher + solution
async function ensureSolution() {
    let pub = (await list("publishers?$select=publisherid&$filter=uniquename eq 'agentfrontdoor'"))[0];
    if (!pub) {
        await call("POST", "publishers", {
            uniquename: "agentfrontdoor", friendlyname: "Agent Front Door", customizationprefix: "afd",
            customizationoptionvalueprefix: 61_420, description: "https://github.com/bonaniibm/agent-front-door",
        });
        pub = (await list("publishers?$select=publisherid&$filter=uniquename eq 'agentfrontdoor'"))[0];
        console.log("Created publisher agentfrontdoor (afd)");
    }
    if (!(await list(`solutions?$select=solutionid&$filter=uniquename eq '${SOLUTION}'`))[0]) {
        await call("POST", "solutions", {
            uniquename: SOLUTION, friendlyname: "Agent Front Door", version: "1.0.0.0",
            description: "Detect, verify and govern customers' personal AI agents in Dynamics 365 Contact Center.",
            "publisherid@odata.bind": `/publishers(${pub.publisherid})`,
        });
        console.log(`Created solution ${SOLUTION}`);
    }
}

const exists = async (path) => {
    try { await call("GET", path); return true; } catch { return false; }
};

async function ensureTables() {
    for (const t of TABLES) {
        const logical = t.schema.toLowerCase();
        if (!(await exists(`EntityDefinitions(LogicalName='${logical}')?$select=LogicalName`))) {
            await call("POST", "EntityDefinitions", {
                "@odata.type": "Microsoft.Dynamics.CRM.EntityMetadata",
                SchemaName: t.schema, DisplayName: label(t.display), DisplayCollectionName: label(t.plural), Description: label(t.description),
                OwnershipType: "OrganizationOwned", HasActivities: false, HasNotes: false, IsActivity: false,
                Attributes: [{ ...t.primary, IsPrimaryName: true }],
            }, inSolution);
            console.log(`Created table ${logical}`);
        }
        for (const c of t.columns) {
            const col = c.SchemaName.toLowerCase();
            const path = `EntityDefinitions(LogicalName='${logical}')/Attributes(LogicalName='${col}')`;
            if (!(await exists(`${path}?$select=LogicalName`))) {
                await call("POST", `EntityDefinitions(LogicalName='${logical}')/Attributes`, c, inSolution);
                console.log(`  + ${logical}.${col}`);
            } else if (c["@odata.type"].endsWith("StringAttributeMetadata")) {
                // Widen a text column created by an older version of this script.
                const cur = await call("GET", `${path}/Microsoft.Dynamics.CRM.StringAttributeMetadata`);
                if (cur.MaxLength < c.MaxLength) {
                    await call("PUT", `${path}/Microsoft.Dynamics.CRM.StringAttributeMetadata`,
                        { ...cur, MaxLength: c.MaxLength }, { ...inSolution, "MSCRM.MergeLabels": "true" });
                    console.log(`  ~ ${logical}.${col} widened to ${c.MaxLength}`);
                }
            }
        }
    }
    await call("POST", "PublishXml", {
        ParameterXml: `<importexportxml><entities>${TABLES.map((t) => `<entity>${t.schema.toLowerCase()}</entity>`).join("")}</entities></importexportxml>`,
    });
}

// ---------------------------------------------------------------- seed
async function upsertByName(set, idField, name, row) {
    const found = (await list(`${set}?$select=${idField}&$filter=afd_name eq '${name.replace(/'/g, "''")}'&$top=1`))[0];
    if (found && !a.reseed) return false;
    if (found) await call("PATCH", `${set}(${found[idField]})`, row);
    else await call("POST", set, { afd_name: name, ...row });
    return true;
}

async function seed() {
    let n = 0;
    for (const p of POLICIES) {
        n += await upsertByName("afd_intentpolicies", "afd_intentpolicyid", p.intent, {
            afd_risktier: p.riskTier, afd_guestallowed: p.guestAllowed, afd_scope: p.scope, afd_stepupoveramount: p.stepUpOverAmount,
            afd_alwaysstepup: p.alwaysStepUp, afd_agentsdenied: p.agentsDenied, afd_ratelimitperhour: p.rateLimitPerHour,
        });
    }
    for (const o of OPERATORS) n += await upsertByName("afd_agentoperators", "afd_agentoperatorid", o.operator, { afd_trust: o.trust, afd_note: o.note ?? "" });
    for (const c of CUSTOMERS) n += await upsertByName("afd_democustomers", "afd_democustomerid", c.name, { afd_customerid: c.customerId, afd_passcode: c.passcode });
    for (const o of ORDERS) {
        n += await upsertByName("afd_demoorders", "afd_demoorderid", o.orderNumber, {
            afd_customerid: o.customerId, afd_customername: o.customerName, afd_postcode: o.postcode, afd_status: o.status,
            afd_eta: o.eta, afd_total: o.total, afd_address: o.address, afd_refunded: o.refunded,
        });
    }
    console.log(`Seed: ${n} row(s) written${a.reseed ? " (reseed)" : ""}`);
}

// ---------------------------------------------------------------- security role + application user
async function ensureRole() {
    const bu = (await list("businessunits?$select=businessunitid&$filter=parentbusinessunitid eq null"))[0];
    let role = (await list(`roles?$select=roleid&$filter=name eq 'Agent Front Door API' and _businessunitid_value eq ${bu.businessunitid}`))[0];
    if (!role) {
        const r = await call("POST", "roles", { name: "Agent Front Door API", "businessunitid@odata.bind": `/businessunits(${bu.businessunitid})` }, inSolution);
        role = { roleid: r.id };
        console.log("Created security role 'Agent Front Door API'");
    }
    const names = TABLES.flatMap((t) => ["Create", "Read", "Write", "Delete", "Append", "AppendTo"].map((v) => `prv${v}${t.schema.toLowerCase()}`));
    const privs = [];
    for (let i = 0; i < names.length; i += 15) {
        const chunk = names.slice(i, i + 15);
        privs.push(...(await list(`privileges?$select=privilegeid,name&$filter=${chunk.map((x) => `name eq '${x}'`).join(" or ")}`)));
    }
    await call("POST", `roles(${role.roleid})/Microsoft.Dynamics.CRM.AddPrivilegesRole`, {
        Privileges: privs.map((p) => ({ PrivilegeId: p.privilegeid, Depth: "Global" })),
    });
    console.log(`Role has ${privs.length} privilege(s) at organization level`);
    return { roleId: role.roleid, businessUnitId: bu.businessunitid };
}

async function ensureAppUser(appId, roleId, businessUnitId) {
    let user = (await list(`systemusers?$select=systemuserid&$filter=applicationid eq ${appId}`))[0];
    if (!user) {
        const r = await call("POST", "systemusers", {
            applicationid: appId, "businessunitid@odata.bind": `/businessunits(${businessUnitId})`,
            firstname: "Agent Front Door", lastname: "API", internalemailaddress: "agent-front-door-api@example.invalid",
        });
        user = { systemuserid: r.id };
        console.log(`Created application user for ${appId}`);
    }
    const basic = (await list(`roles?$select=roleid&$filter=name eq 'Basic User' and _businessunitid_value eq ${businessUnitId}`))[0];
    for (const id of [roleId, basic?.roleid].filter(Boolean)) {
        try {
            await call("POST", `systemusers(${user.systemuserid})/systemuserroles_association/$ref`, { "@odata.id": `${a.url.replace(/\/$/, "")}/api/data/v9.2/roles(${id})` });
        } catch (e) {
            if (!String(e).includes("Cannot insert duplicate key")) throw e;
        }
    }
    console.log("Application user has the Front Door role" + (basic ? " and Basic User" : ""));
}

await ensureSolution();
await ensureTables();
await seed();
const { roleId, businessUnitId } = await ensureRole();
if (a["app-id"]) await ensureAppUser(a["app-id"], roleId, businessUnitId);
console.log("Done.");
