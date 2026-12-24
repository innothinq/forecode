/**
 * The platform's tokens for the runtime API: one per call, signed with the platform's Ed25519 key, for
 * one deployment (`aud`), one operation (`op`), one person or AI (`sub`, `origin`), valid for a minute.
 */

export interface RuntimeClaims {
  aud: string;
  op: string;
  sub: string;
  origin: "person" | "ai" | "service";
  iat: number;
  exp: number;
  jti: string;
}

/** The platform's public keys, a JWK set (`<platform>/.well-known/forecode-runtime-keys`). */
export interface RuntimeKeys {
  keys: { kty: string; crv: string; x: string; kid: string; alg?: string }[];
}

const ED25519 = { name: "Ed25519" } as const;
const decode = (text: string) => Uint8Array.from(atob(text.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
const json = (text: string): unknown => JSON.parse(new TextDecoder().decode(decode(text)));

export interface TokenCheck {
  /** The claims of a valid token for this deployment and operation; undefined for anything else. */
  verify(token: string, op: string): Promise<RuntimeClaims | undefined>;
}

/**
 * Checks tokens against the platform's keys. The keys are fetched once and again when a token names a
 * key not among them (the platform rotated its key), at most every `refetchSeconds`. A token is
 * accepted once: a replayed one is refused until it expires.
 */
export function tokenCheck(options: { audience: string; keys: () => Promise<RuntimeKeys>; now?: () => Date; refetchSeconds?: number }): TokenCheck {
  const now = options.now ?? (() => new Date());
  let keys: RuntimeKeys | undefined;
  let fetchedAt = -Infinity;
  const used = new Map<string, number>();

  async function key(kid: string): Promise<CryptoKey | undefined> {
    let jwk = keys?.keys.find((k) => k.kid === kid);
    if (!jwk && now().getTime() - fetchedAt >= (options.refetchSeconds ?? 30) * 1000) {
      fetchedAt = now().getTime();
      keys = await options.keys();
      jwk = keys.keys.find((k) => k.kid === kid);
    }
    if (!jwk || jwk.kty !== "OKP" || jwk.crv !== "Ed25519") return undefined;
    return crypto.subtle.importKey("jwk", { kty: jwk.kty, crv: jwk.crv, x: jwk.x }, ED25519, false, ["verify"]);
  }

  return {
    async verify(token, op) {
      const [header, payload, signature] = token.split(".");
      if (!header || !payload || !signature) return undefined;
      try {
        const { alg, kid } = json(header) as { alg?: string; kid?: string };
        if (alg !== "EdDSA" || !kid) return undefined;
        const publicKey = await key(kid);
        if (!publicKey) return undefined;
        if (!(await crypto.subtle.verify(ED25519, publicKey, decode(signature), new TextEncoder().encode(`${header}.${payload}`)))) return undefined;
        const claims = json(payload) as RuntimeClaims;
        const seconds = Math.floor(now().getTime() / 1000);
        if (claims.aud !== options.audience || claims.op !== op || claims.exp < seconds || claims.iat > seconds + 5) return undefined;
        if (claims.origin !== "person" && claims.origin !== "ai" && claims.origin !== "service") return undefined;
        for (const [jti, exp] of used) if (exp < seconds) used.delete(jti);
        if (used.has(claims.jti)) return undefined;
        used.set(claims.jti, claims.exp);
        return claims;
      } catch {
        return undefined;
      }
    },
  };
}

/** The keys from the platform's well-known address. */
export function platformKeys(platform: string, fetcher: typeof fetch = fetch): () => Promise<RuntimeKeys> {
  const url = new URL("/.well-known/forecode-runtime-keys", platform);
  return async () => {
    const response = await fetcher(url, { signal: AbortSignal.timeout(5000) });
    if (!response.ok) throw new Error(`${url}: ${response.status}`);
    return (await response.json()) as RuntimeKeys;
  };
}
