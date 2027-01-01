import { createHash } from "node:crypto";
import type { Authenticator, Caller, Clock } from "@forecode/core";
import { systemClock } from "@forecode/core";

/**
 * How a service finds its caller. The service sees only `Authenticator`; which identity
 * stands behind it is configuration.
 */

export interface IdentityAuthenticatorOptions {
  /** The identity service: `https://accounts.example.com`. */
  issuer: string;
  /** This app, as the identity knows it (its roles and token scopes are per app). */
  app: string;
  /** Personal tokens start with it (default `fc`). */
  tokenPrefix?: string;
  /** How long an answer is kept (default 60 s): a revoked token works at most this long. */
  cacheSeconds?: number;
  fetch?: (request: Request) => Promise<Response>;
  clock?: Clock;
}

/**
 * Bearer tokens checked with the identity service: a personal token of an AI by introspection, an access
 * token of a signed-in person by userinfo; one that says nothing about a person is an agent's, connected by
 * OAuth, and is introspected too. Answers are cached briefly, by the token's hash.
 */
export function identityAuthenticator(options: IdentityAuthenticatorOptions): Authenticator {
  const send = options.fetch ?? ((request: Request) => fetch(request));
  const clock = options.clock ?? systemClock;
  const ttl = (options.cacheSeconds ?? 60) * 1000;
  const prefix = `${options.tokenPrefix ?? "fc"}_`;
  const cache = new Map<string, { caller: Caller | undefined; until: number }>();

  async function introspect(token: string): Promise<Caller | undefined> {
    const res = await send(
      new Request(new URL("/api/tokens/introspect", options.issuer), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token, app: options.app }),
      }),
    );
    if (!res.ok) throw new Error(`identity: introspection answered ${res.status}`);
    return ((await res.json()) as { caller: Caller | null }).caller ?? undefined;
  }

  async function lookup(token: string): Promise<Caller | undefined> {
    if (token.startsWith(prefix)) return introspect(token);
    const res = await send(new Request(new URL("/me", options.issuer), { headers: { authorization: `Bearer ${token}` } }));
    if (res.status === 401 || res.status === 403) return introspect(token);
    if (!res.ok) throw new Error(`identity: userinfo answered ${res.status}`);
    const info = (await res.json()) as { sub: string; email?: string; roles?: Record<string, string[]> };
    return { id: info.sub, origin: "person", email: info.email, roles: info.roles?.[options.app] ?? [], scopes: [] };
  }

  return {
    async authenticate(request) {
      const token = /^Bearer (\S+)$/.exec(request.headers.get("authorization") ?? "")?.[1];
      if (!token) return undefined;
      const key = createHash("sha256").update(token).digest("base64url");
      const now = clock.now().getTime();
      const hit = cache.get(key);
      if (hit && hit.until > now) return hit.caller;
      const caller = await lookup(token);
      cache.set(key, { caller, until: now + ttl });
      if (cache.size > 10_000) for (const [k, v] of cache) if (v.until <= now) cache.delete(k);
      return caller;
    },
  };
}

/**
 * Fixed people for tests and the local run: `Authorization: Bearer ayse` is the person `ayse`,
 * `Bearer ayse:ai` her AI.
 */
export function localAuthenticator(people: Record<string, { roles?: string[]; scopes?: string[]; email?: string }>): Authenticator {
  return {
    async authenticate(request) {
      const token = /^Bearer (\S+)$/.exec(request.headers.get("authorization") ?? "")?.[1];
      if (!token) return undefined;
      const [id, origin] = token.split(":");
      const person = people[id!];
      if (!person) return undefined;
      return { id: id!, origin: origin === "ai" ? "ai" : "person", email: person.email, roles: person.roles ?? [], scopes: person.scopes ?? [] };
    },
  };
}

/** For `handler(api, { actor })`, `mcp(api, { actor })` and `route({ actor })`. */
export const callerOf = (authenticator: Authenticator) => (request: Request) => authenticator.authenticate(request);

export * from "./services.ts";
export * from "./browser.ts";
