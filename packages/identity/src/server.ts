import { randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { exportJWK, generateKeyPair } from "jose";
import Provider, { errors, type ClientMetadata, type Configuration, type InteractionResults } from "oidc-provider";
import { RuleError, type Caller, type Ports, languageOf, type Language } from "@forecode/core";
import { handler, type Api, type ServeOptions } from "@forecode/api";
import { identityAgents, isAgent } from "./agents.ts";
import { identityApps, type Apps } from "./apps.ts";
import { identityApi } from "./api.ts";
import { storeAdapter } from "./adapter.ts";
import { fill, textsOf, type IdentityConfig } from "./config.ts";
import { identityPeople, type People } from "./people.ts";
import { identityTokens, type Tokens } from "./tokens.ts";

/**
 * The identity service: an OIDC issuer (node-oidc-provider, certified) whose only sign-in is a link by
 * mail. The apps are OIDC clients (authorization code + PKCE); all of them are first-party, so consent
 * is granted without asking. AI agents register themselves and always ask (agents.ts).
 */
export interface Identity {
  handle: (req: IncomingMessage, res: ServerResponse) => Promise<void>;
  provider: Provider;
  people: People;
  tokens: Tokens;
  apps: Apps;
  /** Its functions, as HTTP, MCP and the runtime API serve them. */
  api: ReturnType<typeof identityApi>;
}

export interface IdentityOptions {
  /**
   * The runtime API the platform calls (`/_forecode/runtime/…`): pass `(api) => runtime({ service, api,
   * ports })` of `@forecode/runtime`, so forecode.dev lists and manages the apps and their people.
   */
  runtime?: (api: Api) => { handle(request: Request): Promise<Response>; observe?: ServeOptions["observe"] };
}

export async function createIdentity(ports: Ports, config: IdentityConfig, options: IdentityOptions = {}): Promise<Identity> {
  const production = config.production ?? process.env.NODE_ENV === "production";
  const days = config.sessionDays ?? 30;
  const apps = identityApps(ports, config);
  const people = identityPeople(ports, config, apps);
  const agents = identityAgents(ports, config);
  const issued = async (value: string) => {
    const token = await provider.AccessToken.find(value);
    if (!token || token.isExpired || !isAgent(token.clientId) || !token.grantId || typeof token.aud !== "string") return undefined;
    return { grantId: token.grantId, audience: token.aud, scopes: [...token.scopes] };
  };
  const tokens = identityTokens(ports, config, people, issued);

  const connectable = Object.values(config.apps ?? {}).some((app) => app.mcp);

  const provider = new Provider(config.issuer, {
    adapter: storeAdapter(ports.store, ports.clock, (id) => (isAgent(id) ? agents.client(id) : apps.client(id)) as Promise<never>),
    clients: await clients(ports, config),
    findAccount: async (_ctx, id) => {
      const person = await people.byId(id);
      if (person?.status !== "admitted") return undefined;
      return {
        accountId: id,
        claims: async () => ({ sub: id, email: person.email, email_verified: true, roles: person.roles }),
      };
    },
    claims: { openid: ["sub"], email: ["email", "email_verified"], roles: ["roles"] },
    scopes: ["openid", "email", "roles", "offline_access"],
    interactions: { url: (_ctx, interaction) => `/interaction/${interaction.uid}` },
    cookies: { keys: await cookieKeys(ports, config, production) },
    jwks: { keys: await signingKeys(ports, config, production) },
    features: {
      devInteractions: { enabled: false },
      revocation: { enabled: true },
      rpInitiatedLogout: { enabled: true },
      resourceIndicators: {
        enabled: true,
        // An agent's token is for one MCP address; an app's is for the identity alone.
        defaultResource: (_ctx, client, oneOf) => (oneOf ?? (isAgent(client.clientId) ? agents.app()?.url : undefined)) as string,
        getResourceServerInfo: (_ctx, address, client) => {
          const app = isAgent(client.clientId) ? agents.app(address) : undefined;
          if (!app) throw new errors.InvalidTarget();
          return { scope: app.scopes.join(" "), audience: app.url, accessTokenFormat: "opaque" as const, accessTokenTTL: 3600 };
        },
      },
    },
    // An agent stays connected when the person signs out of their browser, until the grant ends.
    expiresWithSession: async (_ctx, code) => !isAgent(code.clientId) && !code.scopes.has("offline_access"),
    issueRefreshToken: async (_ctx, client, code) => client.grantTypeAllowed("refresh_token") && (isAgent(client.clientId) || code.scopes.has("offline_access")),
    ...(connectable ? { discovery: { registration_endpoint: `${config.issuer}/register` } } : {}),
    pkce: { required: () => true },
    ttl: {
      Session: days * 86400,
      Grant: days * 86400,
      RefreshToken: days * 86400,
      Interaction: 3600,
      AccessToken: 3600,
      IdToken: 3600,
      AuthorizationCode: 60,
    },
    renderError: (ctx, _out, error) => {
      ctx.type = "html";
      ctx.body = page(config.name, `<p>${escape((error as Error).message)}</p>`, "en");
    },
  } satisfies Configuration);
  provider.proxy = true;
  // An app got its tokens: the person is in. Not waited for, and a failure keeps nobody out.
  provider.on("grant.success", (ctx) => {
    const app = ctx.oidc.client?.clientId;
    const id = ctx.oidc.entities.Account?.accountId;
    if (app && id && !isAgent(app)) people.signedIn(id, app).catch((error: unknown) => console.error(JSON.stringify({ level: "error", event: "identity.signInNotNoted", error: String(error) })));
  });
  // An agent ended its connection itself, or a stolen refresh token was used twice: no longer listed as active.
  provider.on("grant.revoked", (ctx, grantId) => {
    const agent = ctx.oidc.client?.clientId;
    if (!isAgent(agent)) return;
    tokens.revoke({ id: agent!, origin: "ai" }, grantId, true).catch((error: unknown) => console.error(JSON.stringify({ level: "error", event: "identity.connectionNotEnded", error: String(error) })));
  });
  const callback = provider.callback();

  // The identity's own API takes the access tokens it issued, to any of its apps, never an agent's.
  const definition = identityApi(config, people, tokens, apps);
  const rt = options.runtime?.(definition);
  const api = handler(definition, {
    ...(rt?.observe ? { observe: rt.observe } : {}),
    actor: async (request): Promise<Caller | undefined> => {
      const bearer = /^Bearer (.+)$/.exec(request.headers.get("authorization") ?? "")?.[1];
      const token = bearer && (await provider.AccessToken.find(bearer));
      if (!token || token.isExpired || !token.accountId || token.aud !== undefined || isAgent(token.clientId)) return undefined;
      const person = await people.byId(token.accountId);
      return person?.status === "admitted" ? { id: person.id, origin: "person", email: person.email, roles: [], scopes: [] } : undefined;
    },
  });

  const language = (req: IncomingMessage) => languageOf(req.headers["accept-language"], config.language);
  const html = (res: ServerResponse, status: number, body: string) => {
    res.writeHead(status, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "content-security-policy": "frame-ancestors 'none'", vary: "accept-language" });
    res.end(page(config.name, body, language(res.req)));
  };

  async function interaction(req: IncomingMessage, res: ServerResponse, uid: string, rest: string) {
    const texts = textsOf(config, language(req));
    const details = await provider.interactionDetails(req, res);
    if (details.uid !== uid) throw new errors.SessionNotFound("interaction mismatch");
    const title = `<h1>${escape(fill(texts.signIn, { name: config.name }))}</h1>`;
    const form = (message = "") =>
      `${title}${message}<form method="post" action="/interaction/${uid}/email">
        <label>${escape(texts.email)}<input type="email" name="email" required autofocus autocomplete="email"></label>
        <button>${escape(texts.sendLink)}</button></form>`;

    if (isAgent(String(details.params.client_id)) && details.prompt.name === "consent") return consent(req, res, details, rest);

    if (rest === "" && req.method === "GET") {
      if (details.prompt.name === "login") return html(res, 200, form());
      // consent: every client is the product's own
      const { prompt, params, session } = details;
      const grant = details.grantId
        ? (await provider.Grant.find(details.grantId))!
        : new provider.Grant({ accountId: session!.accountId, clientId: params.client_id as string });
      const missing = prompt.details as { missingOIDCScope?: string[]; missingOIDCClaims?: string[]; missingResourceScopes?: Record<string, string[]> };
      if (missing.missingOIDCScope) grant.addOIDCScope(missing.missingOIDCScope.join(" "));
      if (missing.missingOIDCClaims) grant.addOIDCClaims(missing.missingOIDCClaims);
      for (const [indicator, scopes] of Object.entries(missing.missingResourceScopes ?? {})) grant.addResourceScope(indicator, scopes.join(" "));
      const grantId = await grant.save();
      return provider.interactionFinished(req, res, { consent: details.grantId ? {} : { grantId } }, { mergeWithLastSubmission: true });
    }

    if (rest === "/email" && req.method === "POST") {
      const body = await form_(req);
      try {
        await people.requestLink(body.get("email") ?? "", uid, String(details.params.client_id), language(req));
      } catch (error) {
        if (error instanceof RuleError) return html(res, 400, form(`<p class="error">${escape(error.message)}</p>`));
        // the mail server does not answer: say so, rather than leave the form waiting
        console.error(JSON.stringify({ level: "error", event: "identity.mailFailed", error: String(error) }));
        return html(res, 503, form(`<p class="error">${escape(texts.mailFailed)}</p>`));
      }
      return html(res, 200, `${title}<p>${escape(fill(texts.checkMail, { minutes: config.linkMinutes ?? 15 }))}</p>`);
    }

    const link = /^\/link\/([A-Za-z0-9_-]{20,})$/.exec(rest);
    if (link && req.method === "GET") {
      // Only the button signs in: mail scanners open links, they don't press buttons.
      return html(
        res,
        200,
        `<h1>${escape(fill(texts.confirm, { name: config.name }))}</h1>
        <form method="post" action="/interaction/${uid}/link/${link[1]}"><button>${escape(texts.confirmButton)}</button></form>`,
      );
    }
    if (link && req.method === "POST") {
      const result = await people.useLink(link[1]!, uid);
      if ("error" in result) return html(res, 400, `<p>${escape(texts.linkInvalid)}</p>`);
      return provider.interactionFinished(req, res, { login: { accountId: result.person.id } }, { mergeWithLastSubmission: false });
    }
    return html(res, 404, "<p>Not found</p>");
  }

  /** What an agent asks for, in words; the person chooses what of it they allow. */
  async function consent(req: IncomingMessage, res: ServerResponse, details: Awaited<ReturnType<Provider["interactionDetails"]>>, rest: string) {
    const texts = textsOf(config, language(req));
    const { params, session } = details;
    const agent = await agents.get(String(params.client_id));
    const person = session && (await people.byId(session.accountId));
    const app = typeof params.resource === "string" ? agents.app(params.resource) : undefined;
    const end = (result: InteractionResults) => provider.interactionFinished(req, res, result, { mergeWithLastSubmission: true });
    if (!agent || !person || !app) return end({ error: "invalid_target", error_description: "one MCP address of an app" });

    const { days = 90, scopes: words = {} } = config.apps![app.id]!.mcp!;
    const wanted = typeof params.scope === "string" ? params.scope.split(" ") : [];
    const asked = app.scopes.filter((s) => wanted.includes(s));
    const values = { name: config.name, agent: agent.name, email: person.email, days, host: new URL(String(params.redirect_uri)).host };
    const form = (message = "") =>
      `<h1>${escape(fill(texts.agentTitle, values))}</h1><p>${escape(fill(texts.agentText, values))}</p>${message}
      <form method="post" action="/interaction/${details.uid}/consent">
        ${asked.map((s) => `<label class="choice"><input type="checkbox" name="scope" value="${escape(s)}" checked> ${escape(words[s] ?? s)}</label>`).join("")}
        <p>${escape(fill(texts.agentReturn, values))}</p>
        <button name="answer" value="allow">${escape(texts.agentAllow)}</button>
        <button name="answer" value="cancel" class="quiet">${escape(texts.agentCancel)}</button></form>`;
    if (rest === "" && req.method === "GET") return html(res, 200, form());
    if (rest !== "/consent" || req.method !== "POST") return html(res, 404, "<p>Not found</p>");

    const body = await form_(req);
    if (body.get("answer") !== "allow") return end({ error: "access_denied", error_description: "the person declined" });
    const allowed = asked.filter((s) => body.getAll("scope").includes(s));
    if (allowed.length === 0) return html(res, 400, form(`<p class="error">${escape(texts.agentNone)}</p>`));

    // Asked again: what was agreed before ends, so one agent is one connection.
    if (details.grantId) await tokens.revoke({ id: person.id, origin: "person" }, details.grantId).catch(() => undefined);
    const seconds = days * 86_400;
    const grant = new provider.Grant({ accountId: person.id, clientId: agent.id, expiresIn: seconds } as never);
    if (wanted.includes("offline_access")) grant.addOIDCScope("offline_access");
    grant.addResourceScope(app.url, allowed.join(" "));
    const refused = asked.filter((s) => !allowed.includes(s));
    if (refused.length) grant.rejectResourceScope(app.url, refused.join(" "));
    const grantId = await grant.save();
    await tokens.connected({ id: person.id, origin: "person" }, { grantId, app: app.id, scopes: allowed, name: agent.name, agent: agent.id, expiresAt: new Date(ports.clock.now().getTime() + seconds * 1000) });
    await agents.used(agent.id);
    return end({ consent: { grantId } });
  }

  /** An agent registers itself (RFC 7591). */
  async function register(req: IncomingMessage, res: ServerResponse) {
    const answer = (status: number, body: unknown) => {
      res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
      res.end(JSON.stringify(body));
    };
    if (req.method !== "POST") return answer(405, { error: "method_not_allowed" });
    try {
      const agent = await agents.register(JSON.parse(await text(req)));
      return answer(201, {
        client_id: agent.id,
        client_id_issued_at: Math.floor(Date.parse(agent.createdAt) / 1000),
        client_name: agent.name,
        redirect_uris: agent.redirectUris,
        token_endpoint_auth_method: "none",
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
      });
    } catch (error) {
      if (error instanceof RuleError) return answer(error.rule === "too_many" ? 429 : 400, { error: error.rule, error_description: error.message });
      if (error instanceof SyntaxError || error instanceof TooLarge) return answer(400, { error: "invalid_client_metadata", error_description: "a JSON object of at most 10 KB" });
      throw error;
    }
  }

  /** Agents ask for every scope the issuer names, or for none: what they get is the app's. */
  function agentRequest(url: URL): string {
    const app = agents.app(url.searchParams.get("resource") ?? undefined);
    const asked = (url.searchParams.get("scope") ?? "").split(" ");
    const scopes = app?.scopes.filter((s) => asked.includes(s)) ?? [];
    url.searchParams.set("scope", [...(scopes.length ? scopes : (app?.scopes ?? [])), ...(asked.includes("offline_access") ? ["offline_access"] : [])].join(" "));
    return url.pathname + url.search;
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", config.issuer);
    const path = url.pathname;
    if (path === "/api/health") {
      res.writeHead(200, { "content-type": "text/plain" });
      res.end("ok");
      return;
    }
    if (path.startsWith("/api/")) return send(res, await api(await toRequest(req, config.issuer)));
    if (rt && path.startsWith("/_forecode/runtime/")) return send(res, await rt.handle(await toRequest(req, config.issuer)));
    if (connectable && path === "/register") return register(req, res);
    if (path === "/.well-known/oauth-authorization-server") req.url = "/.well-known/openid-configuration";
    if (path === "/auth" && isAgent(url.searchParams.get("client_id") ?? undefined)) req.url = agentRequest(url);
    const match = /^\/interaction\/([A-Za-z0-9_-]+)(\/.*)?$/.exec(path);
    if (!match) return callback(req, res);
    try {
      await interaction(req, res, match[1]!, match[2] ?? "");
    } catch (error) {
      if (error instanceof errors.SessionNotFound) return html(res, 400, `<p>${escape(textsOf(config, language(req)).sameBrowser)}</p>`);
      console.error(error);
      return html(res, 500, `<p>${escape(textsOf(config, language(req)).unexpected)}</p>`);
    }
  }

  return { handle, provider, people, tokens, apps, api: definition };
}

/** Runs the identity service on a port (the container's entry). */
export async function serveIdentity(ports: Ports, config: IdentityConfig, options: IdentityOptions & { port?: number } = {}): Promise<Server> {
  const identity = await createIdentity(ports, config, options);
  const server = createServer((req, res) => void identity.handle(req, res));
  const port = options.port ?? Number(process.env.PORT ?? 3000);
  await new Promise<void>((done) => server.listen(port, done));
  console.info(`${config.name}: ${config.issuer} on port ${port}`);
  return server;
}

/* ---------- secrets ---------- */

async function clients(ports: Ports, config: IdentityConfig): Promise<ClientMetadata[]> {
  return Promise.all(
    config.clients.map(async (c): Promise<ClientMetadata> => {
      const secret = c.secret ? await ports.secrets.get(c.secret) : undefined;
      if (c.secret && !secret) throw new Error(`client ${c.id}: secret "${c.secret}" is not set`);
      return {
        client_id: c.id,
        ...(secret ? { client_secret: secret } : { token_endpoint_auth_method: "none" }),
        redirect_uris: c.redirectUris,
        post_logout_redirect_uris: c.postLogoutRedirectUris ?? [],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
      };
    }),
  );
}

async function signingKeys(ports: Ports, config: IdentityConfig, production: boolean) {
  const name = config.secrets?.signingKeys ?? "signing-keys";
  const value = await ports.secrets.get(name);
  if (value) {
    const parsed = JSON.parse(value) as { keys?: unknown[] } | unknown[];
    return (Array.isArray(parsed) ? parsed : (parsed.keys ?? [])) as never[];
  }
  if (production) throw new Error(`secret "${name}" is not set`);
  console.warn(`identity: secret "${name}" is not set; a key for this run only (tokens end with it)`);
  const { privateKey } = await generateKeyPair("RS256", { extractable: true });
  return [{ ...(await exportJWK(privateKey)), kid: randomBytes(6).toString("hex"), alg: "RS256", use: "sig" }] as never[];
}

async function cookieKeys(ports: Ports, config: IdentityConfig, production: boolean): Promise<string[]> {
  const name = config.secrets?.cookieKeys ?? "cookie-keys";
  const value = await ports.secrets.get(name);
  if (value) return value.split(",").map((k) => k.trim()).filter(Boolean);
  if (production) throw new Error(`secret "${name}" is not set`);
  return [randomBytes(32).toString("base64url")];
}

/* ---------- node ⇄ web ---------- */

async function toRequest(req: IncomingMessage, base: string): Promise<Request> {
  const chunks: Buffer[] = [];
  if (req.method !== "GET" && req.method !== "HEAD") for await (const chunk of req) chunks.push(chunk as Buffer);
  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers)) if (typeof v === "string") headers.set(k, v);
  return new Request(new URL(req.url ?? "/", base), { method: req.method, headers, body: chunks.length ? Buffer.concat(chunks) : undefined });
}

async function send(res: ServerResponse, response: Response): Promise<void> {
  const headers: Record<string, string> = {};
  response.headers.forEach((value, key) => (headers[key] = value));
  res.writeHead(response.status, headers);
  res.end(Buffer.from(await response.arrayBuffer()));
}

/* ---------- pages ---------- */

class TooLarge extends Error {}

const form_ = async (req: IncomingMessage) => new URLSearchParams(await text(req));

async function text(req: IncomingMessage): Promise<string> {
  let body = "";
  for await (const chunk of req) {
    body += chunk;
    if (body.length > 10_000) throw new TooLarge("more than 10 KB");
  }
  return body;
}

const escape = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function page(name: string, body: string, language: Language): string {
  return `<!doctype html><html lang="${language}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escape(name)}</title><style>
body{font:16px/1.5 system-ui,sans-serif;max-width:26rem;margin:12vh auto;padding:0 1rem;color:#1d1d1f;background:#fff}
h1{font-size:1.3rem}label{display:block;margin:1rem 0}input{display:block;width:100%;box-sizing:border-box;padding:.6rem;margin-top:.3rem;font:inherit;border:1px solid #bbb;border-radius:6px}
button{padding:.6rem 1.2rem;font:inherit;border:0;border-radius:6px;background:#1d1d1f;color:#fff;cursor:pointer}.error{color:#b00020}
.choice{display:flex;gap:.6rem;align-items:center;margin:.6rem 0}.choice input{display:inline;width:auto;margin:0}.quiet{background:none;color:inherit;text-decoration:underline}
@media (prefers-color-scheme:dark){body{background:#111;color:#eee}input{background:#222;color:#eee;border-color:#444}button{background:#eee;color:#111}.quiet{background:none;color:inherit}}
</style></head><body>${body}</body></html>`;
}
