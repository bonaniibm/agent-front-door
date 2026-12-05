import { DataverseStore } from "./core/dataverseStore.ts";
import { FrontDoor } from "./core/frontdoor.ts";
import { loadKeys, type Keys } from "./core/mandate.ts";
import { MemoryStore } from "./core/memoryStore.ts";
import type { Store } from "./core/types.ts";

/** Builds the Front Door once per Functions host instance. */
let instance: Promise<{ fd: FrontDoor; keys: Keys; store: Store }> | undefined;

export function app() {
    instance ??= (async () => {
        const keys = await loadKeys(process.env.AFD_SIGNING_KEY);
        const store: Store = process.env.DATAVERSE_URL
            ? new DataverseStore({
                  url: process.env.DATAVERSE_URL,
                  tenantId: env("DATAVERSE_TENANT_ID"),
                  clientId: env("DATAVERSE_CLIENT_ID"),
                  clientSecret: env("DATAVERSE_CLIENT_SECRET"),
              })
            : new MemoryStore();
        const base = (process.env.AFD_PUBLIC_URL ?? "http://localhost:7071").replace(/\/$/, "");
        const fd = new FrontDoor(store, keys, { consentUrl: `${base}/api/consent` });
        return { fd, keys, store };
    })();
    return instance;
}

function env(name: string): string {
    const v = process.env[name];
    if (!v) throw new Error(`Missing app setting ${name}`);
    return v;
}
