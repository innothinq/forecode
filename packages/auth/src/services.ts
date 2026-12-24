import { createHash } from "node:crypto";
import type { Authenticator, Caller, Clock } from "@forecode/core";
import { systemClock } from "@forecode/core";

/**
 * Services that call each other through the platform's grants (forecode.dev ADR-0013). The caller gets a
 * token for one target with its own credential; the target checks it with the platform's public keys.
 * Callers from outside the workspace bring an API token, which the target has the platform explain.
 */

const API_TOKEN = /^fcs_/;
const ED25519 = { name: "Ed25519" } as const;

interface Jwk {
  kty: string;
  crv: string;
  x: string;
  kid: string;
}

interface ServiceClaims {
  aud: string;
  sub: string;
  origin: string;
  use: string;
  functions: string[];
  iat: number;
  exp: number;
}

export interface ServiceAuthenticatorOptions {
  /** This deployment's ID (`FORECODE_DEPLOYMENT`): the audience of its callers' tokens. */
  deployment: string;
  /** `FORECODE_PLATFORM`: `https://forecode.dev`. */
  platform: string;
  fetch?: (request: Request) => Promise<Response>;
  clock?: Clock;
}

const part = (text: string): unknown => JSON.parse(Buffer.from(text, "base64url").toString("utf8"));

/** Finds the service that calls: by a token of the platform or an API token; undefined for any other bearer. */
export function serviceAuthenticator(options: ServiceAuthenticatorOptions): Authenticator {
  const send = options.fetch ?? ((request: Request) => fetch(request));
  const now = () => (options.clock ?? systemClock).now().getTime();
  let keys: Jwk[] = [];
  let fetchedAt = -Infinity;
  const explained = new Map<string, { caller: Caller | undefined; until: number }>();

  async function keyOf(kid: string): Promise<CryptoKey | undefined> {
    let jwk = keys.find((k) => k.kid === kid);
    // An unknown key: the platform may have a new one. Asked at most every 30 s.
    if (!jwk && now() - fetchedAt >= 30_000) {
      fetchedAt = now();
      const res = await send(new Request(new URL("/.well-known/forecode-runtime-keys", options.platform), { signal: AbortSignal.timeout(5000) }));
      if (!res.ok) throw new Error(`platform: keys answered ${res.status}`);
      keys = ((await res.json()) as { keys: Jwk[] }).keys;
      jwk = keys.find((k) => k.kid === kid);
    }
    if (jwk?.kty !== "OKP" || jwk.crv !== "Ed25519") return undefined;
    return crypto.subtle.importKey("jwk", { kty: jwk.kty, crv: jwk.crv, x: jwk.x }, ED25519, false, ["verify"]);
  }

  async function signed(token: string): Promise<Caller | undefined> {
    const [header, payload, signature, more] = token.split(".");
    if (!header || !payload || !signature || more !== undefined) return undefined;
    let head: { alg?: string; kid?: string };
    let claims: ServiceClaims;
    try {
      head = part(header) as typeof head;
      claims = part(payload) as ServiceClaims;
    } catch {
      return undefined;
    }
    // Another issuer's token (a person's access token) is not ours to judge: no key is asked for.
    if (head.alg !== "EdDSA" || !head.kid || claims.use !== "service") return undefined;
    const key = await keyOf(head.kid);
    if (!key || !(await crypto.subtle.verify(ED25519, key, Buffer.from(signature, "base64url"), new TextEncoder().encode(`${header}.${payload}`)))) return undefined;
    const seconds = Math.floor(now() / 1000);
    if (claims.aud !== options.deployment || claims.origin !== "service" || claims.exp <= seconds || claims.iat > seconds + 5) return undefined;
    return { id: claims.sub, origin: "service", roles: [], scopes: [], functions: claims.functions };
  }

  async function apiToken(token: string): Promise<Caller | undefined> {
    const key = createHash("sha256").update(token).digest("base64url");
    const hit = explained.get(key);
    if (hit && hit.until > now()) return hit.caller;
    const res = await send(
      new Request(new URL("/api/service-token/introspect", options.platform), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ deployment: options.deployment, token }),
        signal: AbortSignal.timeout(5000),
      }),
    );
    if (!res.ok) throw new Error(`platform: introspection answered ${res.status}`);
    const { caller: found } = (await res.json()) as { caller: { id: string; functions: string[]; expiresAt: string } | null };
    const caller: Caller | undefined = found ? { id: found.id, origin: "service", roles: [], scopes: [], functions: found.functions } : undefined;
    // Kept a minute at most, never past the token's end.
    explained.set(key, { caller, until: Math.min(now() + 60_000, found ? Date.parse(found.expiresAt) : Infinity) });
    if (explained.size > 10_000) for (const [k, v] of explained) if (v.until <= now()) explained.delete(k);
    return caller;
  }

  return {
    async authenticate(request) {
      const token = /^Bearer (\S+)$/.exec(request.headers.get("authorization") ?? "")?.[1];
      if (!token) return undefined;
      return API_TOKEN.test(token) ? apiToken(token) : signed(token);
    },
  };
}

/** The first authenticator that knows the caller: `anyOf(serviceAuthenticator(…), identityAuthenticator(…))`. */
export function anyOf(...authenticators: Authenticator[]): Authenticator {
  return {
    async authenticate(request) {
      for (const a of authenticators) {
        const caller = await a.authenticate(request);
        if (caller) return caller;
      }
      return undefined;
    },
  };
}

export interface ServiceTokensOptions {
  /** This deployment's ID (`FORECODE_DEPLOYMENT`). */
  deployment: string;
  /** Its credential (`FORECODE_SERVICE_SECRET`). */
  secret: string;
  platform: string;
  fetch?: (request: Request) => Promise<Response>;
  clock?: Clock;
}

/**
 * Tokens to call other deployments, kept until half a minute before they end:
 * `createClient(contract, { baseUrl, token: serviceTokens(…).for("<deployment>") })`.
 */
export function serviceTokens(options: ServiceTokensOptions): { for(target: string): () => Promise<string> } {
  const send = options.fetch ?? ((request: Request) => fetch(request));
  const now = () => (options.clock ?? systemClock).now().getTime();
  const held = new Map<string, { token: Promise<string>; until: number }>();

  async function ask(audience: string): Promise<{ token: string; seconds: number }> {
    const res = await send(
      new Request(new URL("/api/service-token", options.platform), {
        method: "POST",
        body: new URLSearchParams({ grant_type: "client_credentials", client_id: options.deployment, client_secret: options.secret, audience }),
        signal: AbortSignal.timeout(5000),
      }),
    );
    if (res.status === 401) throw new Error(`no access to ${audience}: ask a lead of its product to grant it`);
    if (!res.ok) throw new Error(`platform: service token answered ${res.status}`);
    const { access_token, expires_in } = (await res.json()) as { access_token: string; expires_in: number };
    return { token: access_token, seconds: expires_in };
  }

  return {
    for: (target) => () => {
      const known = held.get(target);
      if (known && known.until > now()) return known.token;
      const asked = ask(target);
      const entry = { token: asked.then((a) => a.token), until: now() + 10_000 };
      held.set(target, entry);
      asked.then(
        (a) => (entry.until = now() + (a.seconds - 30) * 1000),
        () => held.get(target) === entry && held.delete(target),
      );
      return entry.token;
    },
  };
}
