import { defineConfig } from "vite";
import { readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";

// Settings come from the deploy scripts' local state (git-ignored), or from VITE_* environment variables:
//   .deploy/azure.local.json          url, functionKey                 (deploy-api.ps1)
//   .deploy/contactcenter.local.json  orgId, omnichannelOrgUrl, widgetAppId
// The function key is only used for the ledger panel and stays on this machine: run the Arena locally only.
const read = (file: string) => {
    const p = resolve(__dirname, "..", ".deploy", file);
    return existsSync(p) ? JSON.parse(readFileSync(p, "utf8").replace(/^﻿/, "")) : {};
};
const az = read("azure.local.json");
const cc = read("contactcenter.local.json");
const env = process.env;

const config = {
    afdUrl: env.VITE_AFD_URL ?? az.url ?? "",
    afdKey: env.VITE_AFD_KEY ?? az.functionKey ?? "",
    orgId: env.VITE_ORG_ID ?? cc.orgId ?? "",
    orgUrl: env.VITE_ORG_URL ?? cc.omnichannelOrgUrl ?? "",
    widgetId: env.VITE_WIDGET_ID ?? cc.widgetAppId ?? "",
};

export default defineConfig({
    // The chat SDK's dependencies expect Node's `global`.
    define: { __AFD_CONFIG__: JSON.stringify(config), global: "globalThis" },
    // The Front Door API allows CORS from this origin only.
    server: { port: 5173, strictPort: true },
});
