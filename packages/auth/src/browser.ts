import { createHash, randomBytes } from "node:crypto";
import type { Caller } from "@forecode/core";
import { identityAuthenticator } from "./index.ts";

/**
 * Sign-in in the browser for a web app: authorization code with PKCE against its identity service, as a
 * public client. The handlers take a `Request` and answer a `Response`, so any framework routes them:
 *
 *   GET /sign-in        → start     (`?to=/path`: where to go afterwards)
 *   GET /auth/callback  → finish
 *   GET /sign-out       → end
 *
 * Only someone with a role in the app gets in: a shared identity service knows people of other apps too.
 * Without an identity service nobody does.
 */

export interface BrowserSignInOptions {
  /** The identity service; by default the setting `FORECODE_IDENTITY_ISSUER`. */
  issuer?: string;
  /** This app as the identity knows it; by default the setting `FORECODE_IDENTITY_CLIENT`. */
  app?: string;
  /** Where the identity returns to; it has to know this path of the app. */
  callback?: string;
  fetch?: (request: Request) => Promise<Response>;
}

/** Why somebody was not signed in, as `?sign-in=…` on the front page. */
export type SignInRefusal = "not-connected" | "unavailable" | "failed" | "no-access";

const SESSION = "fc_session";
const PENDING = "fc_sign_in";

interface Pending {
  state: string;
  verifier: string;
  to: string;
}

/** The app's address as the browser sees it. The identity accepts only return addresses it knows. */
function originOf(request: Request): string {
  const url = new URL(request.url);
  const first = (name: string) => request.headers.get(name)?.split(",")[0]?.trim();
  const host = first("x-forwarded-host") ?? first("host") ?? url.host;
  const proto = first("x-forwarded-proto") ?? url.protocol.replace(":", "");
  return `${proto === "https" ? "https" : "http"}://${host}`;
}

/** A path of this app, never another site. */
function localPath(to: string | null): string {
  return to && /^\/(?![/\\])[^\\\s]*$/.test(to) ? to : "/";
}

function cookieOf(request: Request, name: string): string | undefined {
  for (const part of (request.headers.get("cookie") ?? "").split(";")) {
    const at = part.indexOf("=");
    if (at > 0 && part.slice(0, at).trim() === name) return part.slice(at + 1).trim();
  }
  return undefined;
}

const cookie = (name: string, value: string, path: string, maxAge: number, secure: boolean) =>
  `${name}=${value}; Path=${path}; Max-Age=${maxAge}; HttpOnly; SameSite=Lax${secure ? "; Secure" : ""}`;

function go(location: string, ...cookies: string[]): Response {
  const headers = new Headers({ location, "cache-control": "no-store" });
  for (const c of cookies) headers.append("set-cookie", c);
  return new Response(null, { status: 302, headers });
}

export function browserSignIn(options: BrowserSignInOptions = {}) {
  const issuer = options.issuer ?? process.env.FORECODE_IDENTITY_ISSUER;
  const app = options.app ?? process.env.FORECODE_IDENTITY_CLIENT;
  const callback = options.callback ?? "/auth/callback";
  const send = options.fetch ?? ((request: Request) => fetch(request));
  const identity = issuer && app ? { issuer, app, authenticator: identityAuthenticator({ issuer, app, fetch: send }) } : undefined;

  const refused = (origin: string, why: SignInRefusal, ...cookies: string[]) => go(`${origin}/?sign-in=${why}`, ...cookies);

  /** The provider's addresses, from its discovery document. */
  async function discover(at: string): Promise<{ authorization_endpoint: string; token_endpoint: string }> {
    const response = await send(new Request(new URL("/.well-known/openid-configuration", at), { signal: AbortSignal.timeout(5000) }));
    if (!response.ok) throw new Error(`identity: discovery answered ${response.status}`);
    return (await response.json()) as { authorization_endpoint: string; token_endpoint: string };
  }

  async function callerOf(token: string): Promise<Caller | undefined> {
    const caller = await identity?.authenticator.authenticate(new Request("http://app/", { headers: { authorization: `Bearer ${token}` } }));
    return caller?.origin === "person" && caller.roles.length ? caller : undefined;
  }

  return {
    /** Whether an identity service is connected; until then the app says so and lets nobody in. */
    connected: Boolean(identity),

    async start(request: Request): Promise<Response> {
      const origin = originOf(request);
      if (!identity) return refused(origin, "not-connected");
      let endpoint: string;
      try {
        endpoint = (await discover(identity.issuer)).authorization_endpoint;
      } catch {
        return refused(origin, "unavailable");
      }
      const pending: Pending = {
        state: randomBytes(16).toString("base64url"),
        verifier: randomBytes(32).toString("base64url"),
        to: localPath(new URL(request.url).searchParams.get("to")),
      };
      const url = new URL(endpoint);
      url.search = new URLSearchParams({
        client_id: identity.app,
        response_type: "code",
        scope: "openid email roles",
        redirect_uri: origin + callback,
        state: pending.state,
        code_challenge: createHash("sha256").update(pending.verifier).digest("base64url"),
        code_challenge_method: "S256",
      }).toString();
      const value = Buffer.from(JSON.stringify(pending)).toString("base64url");
      return go(url.href, cookie(PENDING, value, callback, 3600, origin.startsWith("https:")));
    },

    async finish(request: Request): Promise<Response> {
      const origin = originOf(request);
      const secure = origin.startsWith("https:");
      const done = cookie(PENDING, "", callback, 0, secure);
      if (!identity) return refused(origin, "not-connected", done);
      const params = new URL(request.url).searchParams;
      let pending: Partial<Pending> = {};
      try {
        pending = JSON.parse(Buffer.from(cookieOf(request, PENDING) ?? "", "base64url").toString()) as Partial<Pending>;
      } catch {
        // no sign-in was started in this browser
      }
      const code = params.get("code");
      if (!code || !pending.state || !pending.verifier || params.get("state") !== pending.state) return refused(origin, "failed", done);
      try {
        const { token_endpoint } = await discover(identity.issuer);
        const response = await send(
          new Request(token_endpoint, {
            method: "POST",
            headers: { "content-type": "application/x-www-form-urlencoded" },
            body: new URLSearchParams({
              grant_type: "authorization_code",
              code,
              redirect_uri: origin + callback,
              client_id: identity.app,
              code_verifier: pending.verifier,
            }).toString(),
          }),
        );
        if (!response.ok) return refused(origin, "failed", done);
        const { access_token: token, expires_in: seconds } = (await response.json()) as { access_token: string; expires_in?: number };
        if (!(await callerOf(token))) return refused(origin, "no-access", done);
        return go(origin + localPath(pending.to ?? null), done, cookie(SESSION, token, "/", seconds ?? 3600, secure));
      } catch {
        return refused(origin, "unavailable", done);
      }
    },

    /** Ends the session in this app; the one at the identity service stays. */
    end(request: Request): Response {
      const origin = originOf(request);
      return go(`${origin}/`, cookie(SESSION, "", "/", 0, origin.startsWith("https:")));
    },

    /** Who is signed in, with their roles in this app, from the request's cookie; nobody without a role. */
    async person(request: Pick<Request, "headers">): Promise<Caller | undefined> {
      const token = cookieOf(request as Request, SESSION);
      return token ? callerOf(token) : undefined;
    },
  };
}

export type BrowserSignIn = ReturnType<typeof browserSignIn>;
