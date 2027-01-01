import { createHash, randomBytes } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Ports } from "@forecode/core";
import { identityAuthenticator } from "@forecode/auth";
import { MemoryMail } from "@forecode/memory";
import { testPorts } from "@forecode/runtime";
import { createIdentity, defineIdentity, type Identity } from "./index.ts";

const MCP = "https://atlas.example.com/mcp";
const CALLBACK = "https://agent.example.net/callback";
const AYSE = "ayse@example.com";

describe("identity: agents connect by OAuth with the MCP address alone", () => {
  let ports: Ports;
  let server: Server;
  let identity: Identity;
  let issuer: string;
  let cookies: Map<string, string>;

  beforeEach(async () => {
    ports = { ...(await testPorts()), mail: new MemoryMail() };
    cookies = new Map();
    let handle: Identity["handle"] | undefined;
    server = createServer((req, res) => void handle!(req, res));
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    issuer = `http://localhost:${(server.address() as AddressInfo).port}`;
    vi.spyOn(console, "warn").mockImplementation(() => {});
    identity = await createIdentity(
      ports,
      defineIdentity({
        issuer,
        name: "Accounts",
        mailFrom: "Accounts <no-reply@example.com>",
        clients: [{ id: "atlas", redirectUris: ["https://atlas.example.com/cb"] }],
        apps: { atlas: { roles: ["leser"], scopes: ["read", "write"], mcp: { url: MCP, scopes: { read: "See everything you see" } } }, beacon: { roles: [], scopes: ["read"] } },
        admission: { admins: ["admin@example.com"] },
      }),
    );
    handle = identity.handle;
    await identity.people.admit(AYSE);
    await identity.people.grant(AYSE, "atlas", ["leser"]);
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await new Promise((done) => server.close(done));
    await ports.close();
  });

  async function go(path: string, form?: URLSearchParams) {
    const res = await fetch(new URL(path, issuer), {
      method: form ? "POST" : "GET",
      redirect: "manual",
      headers: { "accept-language": "en", cookie: [...cookies].map(([k, v]) => `${k}=${v}`).join("; ") },
      body: form,
    });
    for (const c of res.headers.getSetCookie()) {
      const [name, ...value] = c.split(";")[0]!.split("=");
      if (/expires=Thu, 01 Jan 1970/i.test(c) || value.join("=") === "") cookies.delete(name!);
      else cookies.set(name!, value.join("="));
    }
    return { status: res.status, location: res.headers.get("location") ?? undefined, headers: res.headers, text: await res.text() };
  }
  /** Until a page answers or the agent's address is reached. */
  async function follow(path: string, form?: URLSearchParams) {
    let at = path;
    let res = await go(path, form);
    for (let i = 0; i < 10 && res.location && new URL(res.location, issuer).origin === issuer; i++) {
      at = res.location;
      res = await go(at);
    }
    return { ...res, at: new URL(at, issuer).pathname };
  }
  const post = (path: string, body: unknown) => fetch(`${issuer}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: typeof body === "string" ? body : JSON.stringify(body) });
  const register = async (redirectUris = [CALLBACK], name = "Claude") =>
    ((await (await post("/register", { client_name: name, redirect_uris: redirectUris, token_endpoint_auth_method: "client_secret_basic", scope: "openid email" })).json()) as { client_id: string }).client_id;

  const verifier = randomBytes(32).toString("base64url");
  const authorize = (client: string, more: Record<string, string> = {}) =>
    `/auth?${new URLSearchParams({ client_id: client, response_type: "code", redirect_uri: CALLBACK, code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256", state: "s1", resource: MCP, ...more })}`;

  /** As far as the consent page, signing in by mail on the way. */
  async function toConsent(client: string, more?: Record<string, string>) {
    let page = await follow(authorize(client, more));
    if (page.text.includes('name="email"')) {
      await go(`${page.at}/email`, new URLSearchParams({ email: AYSE }));
      const link = new URL(/https?:\/\/\S+/.exec((ports.mail as MemoryMail).sent.at(-1)!.text)![0]).pathname;
      page = await follow(link, new URLSearchParams());
    }
    return page;
  }
  const answer = (at: string, scopes: string[], choice = "allow") => follow(`${at}/consent`, new URLSearchParams([...scopes.map((s) => ["scope", s]), ["answer", choice]]));
  const token = async (body: Record<string, string>) => {
    const res = await fetch(`${issuer}/token`, { method: "POST", body: new URLSearchParams(body) });
    return { status: res.status, ...((await res.json()) as { access_token: string; refresh_token: string; scope: string; id_token?: string; error?: string }) };
  };
  const exchange = (client: string, location: string, redirect = CALLBACK) =>
    token({ grant_type: "authorization_code", code: new URL(location).searchParams.get("code")!, redirect_uri: redirect, client_id: client, code_verifier: verifier, resource: MCP });
  const as = (bearer: string, app = "atlas") =>
    identityAuthenticator({ issuer, app, cacheSeconds: 0 }).authenticate(new Request("http://x", { headers: { authorization: `Bearer ${bearer}` } }));
  async function connect(scopes = ["read", "write"], more?: Record<string, string>) {
    const client = await register();
    const page = await toConsent(client, more);
    return { client, ...(await exchange(client, (await answer(page.at, scopes)).location!)) };
  }

  it("names what an agent needs to know, also where RFC 8414 has it", async () => {
    for (const path of ["openid-configuration", "oauth-authorization-server"])
      expect(await (await fetch(`${issuer}/.well-known/${path}`)).json()).toMatchObject({
        issuer,
        registration_endpoint: `${issuer}/register`,
        code_challenge_methods_supported: ["S256"],
        scopes_supported: expect.arrayContaining(["offline_access"]),
        token_endpoint_auth_methods_supported: expect.arrayContaining(["none"]),
      });
  });

  it("registers an agent as a public client, and refuses addresses that are neither https nor this computer", async () => {
    const res = await post("/register", { client_name: " Claude\n<b> ", redirect_uris: [CALLBACK, "http://localhost:1234/cb"] });
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({ client_id: expect.stringMatching(/^agent_/), client_name: "Claude <b>", token_endpoint_auth_method: "none" });
    for (const bad of [[], ["http://agent.example.net/cb"], ["javascript:alert(1)"], ["https://a@agent.example.net/"], ["https://agent.example.net/#x"], [7], "x"]) {
      const refused = await post("/register", { redirect_uris: bad });
      expect([refused.status, ((await refused.json()) as { error: string }).error]).toEqual([400, "invalid_redirect_uri"]);
    }
    expect((await post("/register", "{")).status).toBe(400);
    expect((await post("/register", JSON.stringify({ redirect_uris: [CALLBACK], client_name: "x".repeat(20_000) }))).status).toBe(400);
  });

  it("asks the person, who sees the agent, where it returns and what it may do", async () => {
    const client = await register([CALLBACK], "<i>Claude</i>");
    const page = await toConsent(client);
    expect(page.text).toContain("&#60;i&#62;Claude");
    expect(page.text).not.toContain("<i>Claude");
    expect(page.text).toContain(AYSE);
    expect(page.text).toContain("agent.example.net");
    expect(page.text).toContain("See everything you see");
    expect(page.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    // nothing chosen: asked again; declined: the agent learns it
    expect((await answer(page.at, [])).text).toContain("Choose at least one.");
    const declined = await answer(page.at, ["read"], "cancel");
    expect(new URL(declined.location!).searchParams.get("error")).toBe("access_denied");
    expect(await identity.tokens.mine({ id: (await identity.people.get(AYSE))!.id, origin: "person" })).toEqual([]);
  });

  it("acts as the person's AI with the scopes allowed, in this app only", async () => {
    // Asks for everything the issuer names, as some agents do.
    const { access_token, scope, id_token } = await connect(["read"], { scope: "openid email roles offline_access read write" });
    expect(scope).toBe("read");
    expect(id_token).toBeUndefined();
    const person = (await identity.people.get(AYSE))!;
    expect(await as(access_token)).toEqual({ id: person.id, origin: "ai", token: expect.any(String), email: AYSE, roles: ["leser"], scopes: ["read"] });
    expect(await as(access_token, "beacon")).toBeUndefined();
  });

  it("never passes for the person: not at the identity's own API, not at userinfo", async () => {
    const { access_token } = await connect();
    const headers = { authorization: `Bearer ${access_token}`, "content-type": "application/json" };
    expect((await fetch(`${issuer}/me`, { headers })).status).toBeGreaterThanOrEqual(401);
    expect((await fetch(`${issuer}/api/tokens/mine`, { headers })).status).toBe(401);
    expect((await fetch(`${issuer}/api/tokens`, { method: "POST", headers, body: JSON.stringify({ app: "atlas", scopes: ["write"] }) })).status).toBe(401);
  });

  it("gets no token for another address, and an app gets none for the MCP address", async () => {
    const client = await register();
    const other = await follow(authorize(client, { resource: "https://beacon.example.com/mcp" }));
    expect(new URL(other.location!).searchParams.get("error")).toBe("invalid_target");
    const app = await follow(authorize("atlas", { redirect_uri: "https://atlas.example.com/cb", scope: "openid read" }));
    expect(new URL(app.location!).searchParams.get("error")).toBe("invalid_target");
    expect((await follow(authorize(client, { redirect_uri: "https://evil.example.org/cb" }))).status).toBe(400);
  });

  it("stays connected by refresh tokens, each used once, and when the person signs out", async () => {
    const { client, refresh_token } = await connect();
    const xsrf = /name="xsrf" value="([^"]+)"/.exec((await go("/session/end")).text)![1]!;
    await follow("/session/end/confirm", new URLSearchParams({ xsrf, logout: "yes" }));
    expect((await follow(authorize(client))).text).toContain('name="email"');
    const renewed = await token({ grant_type: "refresh_token", refresh_token, client_id: client });
    expect(await as(renewed.access_token)).toMatchObject({ origin: "ai", scopes: ["read", "write"] });
    // used a second time, perhaps by a thief: the connection ends for both
    expect(await token({ grant_type: "refresh_token", refresh_token, client_id: client })).toMatchObject({ status: 400, error: "invalid_grant" });
    await vi.waitFor(async () => expect(await as(renewed.access_token)).toBeUndefined());
    expect((await token({ grant_type: "refresh_token", refresh_token: renewed.refresh_token, client_id: client })).status).toBe(400);
  });

  it("is listed with the person's tokens and ended there, at once", async () => {
    const { client, access_token, refresh_token } = await connect();
    const actor = { id: (await identity.people.get(AYSE))!.id, origin: "person" as const };
    const [connection] = await identity.tokens.mine(actor);
    expect(connection).toMatchObject({ name: "Claude", app: "atlas", agent: client, scopes: ["read", "write"] });
    expect(Date.parse(connection!.expiresAt) - Date.parse(connection!.createdAt)).toBeCloseTo(90 * 86_400_000, -4);
    await expect(identity.tokens.revoke({ id: "someone", origin: "person" }, connection!.id)).rejects.toThrow(/own token/);
    await identity.tokens.revoke(actor, connection!.id);
    expect(await as(access_token)).toBeUndefined();
    expect(await token({ grant_type: "refresh_token", refresh_token, client_id: client })).toMatchObject({ error: "invalid_grant" });
    // it can ask again, and the person is asked again
    expect((await toConsent(client)).text).toContain("Connect Claude to Accounts?");
  });

  it("stops with the person's access", async () => {
    const { access_token } = await connect();
    await identity.people.decline(AYSE);
    expect(await as(access_token)).toBeUndefined();
  });

  it("returns to any port on this computer, and asks each time", async () => {
    const client = await register(["http://localhost/callback"], "Claude Code");
    const redirect = "http://localhost:53682/callback";
    for (let i = 0; i < 2; i++) {
      const page = await toConsent(client, { redirect_uri: redirect, scope: "" });
      expect(page.text).toContain("localhost:53682");
      // without `resource` too: there is one MCP address
      const done = await go(`${page.at}/consent`, new URLSearchParams([["scope", "read"], ["answer", "allow"]]));
      const back = await go(done.location!);
      expect(back.location).toMatch(/^http:\/\/localhost:53682\/callback\?code=/);
      expect((await exchange(client, back.location!, redirect)).status).toBe(200);
    }
    const mine = await identity.tokens.mine({ id: (await identity.people.get(AYSE))!.id, origin: "person" });
    expect(mine.filter((t) => !t.revokedAt)).toHaveLength(1);
  });
});
