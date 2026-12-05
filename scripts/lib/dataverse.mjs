// Small Dataverse Web API helper shared by the setup scripts.
import { execSync } from "node:child_process";

export function args() {
    const a = process.argv.slice(2);
    const out = { _: [] };
    for (let i = 0; i < a.length; i++) {
        if (a[i].startsWith("--")) {
            const k = a[i].slice(2);
            const next = a[i + 1];
            if (next === undefined || next.startsWith("--")) out[k] = true;
            else { out[k] = next; i++; }
        } else out._.push(a[i]);
    }
    return out;
}

/**
 * Token: DATAVERSE_TOKEN, or the Azure CLI. Tip: keep the sandbox tenant in its own CLI profile
 * (set AZURE_CONFIG_DIR) so your default az account is never changed.
 */
export function client(url, tenant) {
    const baseUrl = url.replace(/\/$/, "");
    const api = `${baseUrl}/api/data/v9.2`;
    let token = process.env.DATAVERSE_TOKEN;
    const getToken = () =>
        (token ??= execSync(`az account get-access-token --resource ${baseUrl}${tenant ? ` --tenant ${tenant}` : ""} --query accessToken -o tsv`, { encoding: "utf8" }).trim());

    async function call(method, path, body, headers = {}) {
        const res = await fetch(path.startsWith("http") ? path : `${api}/${path}`, {
            method,
            headers: {
                Authorization: `Bearer ${getToken()}`,
                "Content-Type": "application/json; charset=utf-8",
                Accept: "application/json",
                "OData-MaxVersion": "4.0",
                "OData-Version": "4.0",
                ...headers,
            },
            body: body === undefined ? undefined : JSON.stringify(body),
        });
        const text = await res.text();
        if (!res.ok) throw new Error(`${method} ${path.split("?")[0]} -> ${res.status} ${text.slice(0, 700)}`);
        if (text) return JSON.parse(text);
        return { id: (res.headers.get("OData-EntityId") ?? "").match(/\(([0-9a-f-]{36})\)/i)?.[1] };
    }
    const list = async (path) => (await call("GET", path)).value ?? [];
    return { call, list, baseUrl, api };
}

export const label = (text) => ({
    LocalizedLabels: [{ "@odata.type": "Microsoft.Dynamics.CRM.LocalizedLabel", Label: text, LanguageCode: 1033 }],
});
