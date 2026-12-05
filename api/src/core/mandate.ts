import { SignJWT, jwtVerify, importPKCS8, importSPKI, exportJWK, generateKeyPair, errors } from "jose";
import type { CryptoKey, JWK } from "jose";
import { randomUUID, createPublicKey } from "node:crypto";
import type { MandateClaims } from "./types.ts";

/**
 * Delegation mandate: a short-lived ES256 JWT that says
 *   "agent X (operated by Y) may act for customer Z, with these scopes, up to this amount".
 * Uses the RFC 8693 actor claim ("act") for the agent, so the delegation model is a published standard.
 * The Personal Agent Protocol (Sierra/Meta, 2026) follows the same idea: guest first, more rights after
 * the customer signs in. This is modelled on it, not an implementation of it.
 */
export const ISSUER = "agent-front-door/consent";
export const AUDIENCE = "contoso-contact-center";
const ALG = "ES256";

export interface Keys {
    privateKey: CryptoKey;
    publicKey: CryptoKey;
    kid: string;
}

export async function loadKeys(privatePem?: string): Promise<Keys> {
    if (privatePem) {
        const pem = privatePem.includes("\\n") ? privatePem.replaceAll("\\n", "\n") : privatePem;
        const privateKey = await importPKCS8(pem, ALG, { extractable: true });
        const spki = createPublicKey(pem).export({ type: "spki", format: "pem" }).toString();
        const publicKey = await importSPKI(spki, ALG, { extractable: true });
        return { privateKey, publicKey, kid: "afd-1" };
    }
    // No key configured: ephemeral key (tests and local runs). Mandates do not survive a restart.
    const { privateKey, publicKey } = await generateKeyPair(ALG, { extractable: true });
    return { privateKey, publicKey, kid: "afd-ephemeral" };
}

export async function jwks(keys: Keys): Promise<{ keys: JWK[] }> {
    const jwk = await exportJWK(keys.publicKey);
    return { keys: [{ ...jwk, kid: keys.kid, alg: ALG, use: "sig" }] };
}

export interface MandateRequest {
    customerId: string;
    agentId: string;
    operator: string;
    scopes: string[];
    maxAmount: number | null;
    ttlSeconds: number;
}

export async function issueMandate(keys: Keys, req: MandateRequest, now = new Date()): Promise<{ token: string; claims: MandateClaims }> {
    const jti = randomUUID();
    const iat = Math.floor(now.getTime() / 1000);
    const exp = iat + req.ttlSeconds;
    const token = await new SignJWT({
        act: { sub: `agent:${req.agentId}`, operator: req.operator },
        scope: req.scopes.join(" "),
        ...(req.maxAmount === null ? {} : { max_amount: req.maxAmount }),
    })
        .setProtectedHeader({ alg: ALG, kid: keys.kid, typ: "JWT" })
        .setIssuer(ISSUER)
        .setAudience(AUDIENCE)
        .setSubject(`customer:${req.customerId}`)
        .setJti(jti)
        .setIssuedAt(iat)
        .setExpirationTime(exp)
        .sign(keys.privateKey);
    return {
        token,
        claims: {
            jti,
            customerId: req.customerId,
            agentId: req.agentId,
            operator: req.operator,
            scopes: req.scopes,
            maxAmount: req.maxAmount,
            expiresAt: new Date(exp * 1000).toISOString(),
        },
    };
}

export type MandateCheck =
    | { ok: true; claims: MandateClaims }
    | { ok: false; reason: "mandate_expired"; claims: MandateClaims }
    | { ok: false; reason: "mandate_invalid"; detail: string };

/** Verifies signature, issuer, audience and expiry. Replay is checked by the caller (needs storage). */
export async function verifyMandate(keys: Keys, token: string, now = new Date()): Promise<MandateCheck> {
    try {
        const { payload } = await jwtVerify(token.trim(), keys.publicKey, {
            issuer: ISSUER,
            audience: AUDIENCE,
            algorithms: [ALG],
            currentDate: now,
        });
        return { ok: true, claims: toClaims(payload as Record<string, unknown>) };
    } catch (e) {
        if (e instanceof errors.JWTExpired) {
            return { ok: false, reason: "mandate_expired", claims: toClaims(e.payload as Record<string, unknown>) };
        }
        return { ok: false, reason: "mandate_invalid", detail: e instanceof Error ? e.message : String(e) };
    }
}

function toClaims(p: Record<string, unknown>): MandateClaims {
    const act = (p.act ?? {}) as { sub?: string; operator?: string };
    const strip = (v: unknown, prefix: string) => (typeof v === "string" && v.startsWith(prefix) ? v.slice(prefix.length) : String(v ?? ""));
    return {
        jti: String(p.jti ?? ""),
        customerId: strip(p.sub, "customer:"),
        agentId: strip(act.sub, "agent:"),
        operator: String(act.operator ?? ""),
        scopes: typeof p.scope === "string" && p.scope ? p.scope.split(/\s+/) : [],
        maxAmount: typeof p.max_amount === "number" ? p.max_amount : null,
        expiresAt: typeof p.exp === "number" ? new Date(p.exp * 1000).toISOString() : "",
    };
}
