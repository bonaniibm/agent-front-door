#!/usr/bin/env node
/**
 * Adds the Agent Front Door context variables to a Dynamics 365 Contact Center workstream, so that
 *  - afd_DeclaredAgent / afd_Mandate can arrive from the chat's customContext (an AI assistant declares itself), and
 *  - afd_CallerClass / afd_MandateSummary / afd_EscalationReason set by the Copilot Studio agent travel on transfer,
 *    where route-to-queue rules and the representative can read them.
 * Copilot Studio passes a global variable to a context variable of the same name. Names are case-sensitive.
 *
 *   node scripts/setup-context-variables.mjs --url https://<org>.crm.dynamics.com --workstream <id> [--tenant <id>]
 *
 * --workstream defaults to workstreamId in .deploy/contactcenter.local.json. Re-running skips variables that exist.
 */
import { readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { args, client } from "./lib/dataverse.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const a = args();
const ccPath = join(root, ".deploy", "contactcenter.local.json");
const cc = existsSync(ccPath) ? JSON.parse(readFileSync(ccPath, "utf8")) : {};
const url = a.url ?? cc.orgUrl;
const workstream = a.workstream ?? cc.workstreamId;
if (!url || !workstream) {
    console.error("Usage: node scripts/setup-context-variables.mjs --url https://<org>.crm.dynamics.com --workstream <id> [--tenant <id>]");
    process.exit(1);
}

const VARIABLES = ["afd_DeclaredAgent", "afd_Mandate", "afd_CallerClass", "afd_MandateSummary", "afd_EscalationReason"];

const { call, list } = client(url, a.tenant);

// The Text value of msdyn_datatype, looked up rather than hard-coded.
const meta = await call("GET",
    "EntityDefinitions(LogicalName='msdyn_ocliveworkstreamcontextvariable')/Attributes(LogicalName='msdyn_datatype')" +
    "/Microsoft.Dynamics.CRM.PicklistAttributeMetadata?$select=LogicalName&$expand=OptionSet($select=Options)");
const text = meta.OptionSet.Options.find((o) => o.Label?.UserLocalizedLabel?.Label?.toLowerCase() === "text");
if (!text) throw new Error("No Text option on msdyn_datatype");

const existing = new Set((await list(
    `msdyn_ocliveworkstreamcontextvariables?$select=msdyn_name&$filter=_msdyn_liveworkstreamid_value eq ${workstream}`))
    .map((v) => v.msdyn_name));

for (const name of VARIABLES) {
    if (existing.has(name)) { console.log(`  exists  ${name}`); continue; }
    await call("POST", "msdyn_ocliveworkstreamcontextvariables", {
        msdyn_name: name,
        msdyn_displayname: name,
        msdyn_datatype: text.Value,
        msdyn_isdisplayable: true,
        msdyn_ismodifiable: true,
        msdyn_islist: false,
        "msdyn_liveworkstreamid@odata.bind": `/msdyn_liveworkstreams(${workstream})`,
    });
    console.log(`  created ${name}`);
}
console.log("Context variables ready.");
