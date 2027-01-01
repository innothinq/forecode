import { createHash, randomBytes } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createRemoteJWKSet, jwtVerify } from "jose";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Ports } from "@forecode/core";
import { identityAuthenticator } from "@forecode/auth";
import { MemoryMail } from "@forecode/memory";
import { testPorts } from "@forecode/runtime";
import { createIdentity, defineIdentity, type Identity } from "./index.ts";

const REDIRECT = "http://localhost:9999/callback";

/** A browser: follows nothing by itself, keeps cookies. */
class Browser {
  private readonly cookies = new Map<string, string>();
  constructor(private readonly base: string, private readonly language = "de-DE,de;q=0.9,en;q=0.8") {}
  async go(path: string, init: { method?: string; form?: Record<string, string> } = {}) {
    const res = await fetch(new URL(path, this.base), {
      method: init.method ?? (init.form ? "POST" : "GET"),
      redirect: "manual",
      headers: {
        "accept-language": this.language,
        cookie: [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; "),
        ...(init.form ? { "content-type": "application/x-www-form-urlencoded" } : {}),
      },
      body: init.form ? new URLSearchParams(init.form) : undefined,
    });
    for (const c of res.headers.getSetCookie()) {
      const [pair] = c.split(";");
      const [name, ...value] = pair!.split("=");
      if (/expires=Thu, 01 Jan 1970/i.test(c) || value.join("=") === "") this.cookies.delete(name!);
      else this.cookies.set(name!, value.join("="));
    }
    return { status: res.status, location: res.headers.get("location") ?? undefined, text: await res.text() };
  }
  /** Follows redirects within the issuer until it leaves it or a page answers. */
  async follow(path: string, init?: { method?: string; form?: Record<string, string> }) {
    let res = await this.go(path, init);
    for (let i = 0; i < 10 && res.location && !res.location.startsWith(REDIRECT); i++) res = await this.go(res.location);
    return res;
  }
}

describe("identity: OIDC with magic links", () => {
  let ports: Ports;
  let server: Server;
  let identity: Identity;
  let issuer: string;
  const mail = () => ports.mail as MemoryMail;

  beforeEach(async () => {
    ports = { ...(await testPorts()), mail: new MemoryMail() };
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
        clients: [{ id: "atlas", redirectUris: [REDIRECT] }],
        apps: { atlas: { roles: ["pruefer", "uebersetzer", "leser"], scopes: ["translate", "review"] } },
        admission: { allow: ["@example.com"], admins: ["admin@example.com"] },
      }),
    );
    handle = identity.handle;
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await new Promise((done) => server.close(done));
    await ports.close();
  });

  async function startSignIn(browser: Browser, button = "Anmeldelink senden") {
    const verifier = randomBytes(32).toString("base64url");
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    const query = new URLSearchParams({
      client_id: "atlas",
      response_type: "code",
      scope: "openid email roles",
      redirect_uri: REDIRECT,
      code_challenge: challenge,
      code_challenge_method: "S256",
      state: "s1",
      nonce: "n1",
    });
    const auth = await browser.go(`/auth?${query}`);
    expect(auth.status).toBe(303);
    const uid = /^\/interaction\/([^/]+)$/.exec(auth.location!)![1]!;
    const form = await browser.go(auth.location!);
    expect(form.text).toContain(button);
    return { uid, verifier };
  }

  const linkOf = (to: string) => {
    const sent = mail().sent.filter((m) => m.to.includes(to)).at(-1);
    return new URL(/https?:\/\/\S+/.exec(sent!.text)![0]).pathname;
  };

  it("speaks English to a browser that does not ask for German, on the pages and in the mail", async () => {
    const browser = new Browser(issuer, "fr, en;q=0.8");
    const { uid } = await startSignIn(browser, "Send sign-in link");
    const sent = await browser.go(`/interaction/${uid}/email`, { form: { email: "ayse@example.com" } });
    expect(sent.text).toContain('<html lang="en">');
    expect(sent.text).toContain("If the address is admitted");
    expect(mail().sent.at(-1)).toMatchObject({ subject: "Accounts: your sign-in link" });
    expect((await browser.go(linkOf("ayse@example.com"))).text).toContain("Sign in now");
  });

  it("signs in by a link: code with PKCE, ID token with the issuer's keys, roles in userinfo", async () => {
    const browser = new Browser(issuer);
    const { uid, verifier } = await startSignIn(browser);
    await identity.people.admit("ayse@example.com");
    await identity.people.grant("ayse@example.com", "atlas", ["uebersetzer"]);

    const sent = await browser.go(`/interaction/${uid}/email`, { form: { email: " Ayse@example.com " } });
    expect(sent.text).toContain("Wenn die Adresse zugelassen ist");
    expect(mail().sent.at(-1)).toMatchObject({ from: "Accounts <no-reply@example.com>", to: ["ayse@example.com"] });
    const link = linkOf("ayse@example.com");

    // Opening the link (a mail scanner too) signs nobody in; the button does.
    expect((await browser.go(link)).text).toContain("Jetzt anmelden");
    expect((await browser.go(link)).text).toContain("Jetzt anmelden");
    const done = await browser.follow(link, { method: "POST" });
    const callback = new URL(done.location!);
    expect(callback.origin + callback.pathname).toBe(REDIRECT);
    expect(callback.searchParams.get("state")).toBe("s1");

    const token = await fetch(`${issuer}/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "authorization_code", code: callback.searchParams.get("code")!, redirect_uri: REDIRECT, client_id: "atlas", code_verifier: verifier }),
    }).then((r) => r.json() as Promise<{ id_token: string; access_token: string }>);

    const { payload } = await jwtVerify(token.id_token, createRemoteJWKSet(new URL(`${issuer}/jwks`)), { issuer, audience: "atlas" });
    expect(payload.nonce).toBe("n1");
    const person = await identity.people.get("ayse@example.com");
    expect(payload.sub).toBe(person!.id);

    const me = await fetch(`${issuer}/me`, { headers: { authorization: `Bearer ${token.access_token}` } }).then((r) => r.json());
    expect(me).toMatchObject({ sub: person!.id, email: "ayse@example.com", email_verified: true, roles: { atlas: ["uebersetzer"] } });

    // Used once: refused over HTTP (the interaction is finished) and by the link itself.
    expect((await browser.go(link, { method: "POST" })).status).toBe(400);
    expect(await identity.people.useLink(link.split("/").at(-1)!, uid)).toEqual({ error: "used" });
    // The first sign-in to the app is noted, once.
    await vi.waitFor(async () => expect((await identity.people.ofApp("atlas"))[0]?.signedInAt).toEqual(expect.any(String)));
    await identity.people.signedIn(person!.id, "atlas");
    const history = await ports.log.readStream({ type: "person", id: person!.id });
    expect(history.map((e) => e.type)).toEqual(["person.requested", "person.admitted", "person.roles_granted", "person.signed_in", "person.app_entered"]);
    await identity.people.access("bea@example.com", "atlas", ["leser"]);
    expect(await identity.people.ofApp("atlas")).toMatchObject([{ email: "ayse@example.com" }, { email: "bea@example.com", signedInAt: null }]);

    // No event has the address, so erasing the person erases it.
    expect(await identity.people.erase("Ayse@example.com")).toBe(true);
    expect(await identity.people.get("ayse@example.com")).toBeUndefined();
    expect(await identity.people.byId(person!.id)).toBeUndefined();
    expect(await identity.people.erase("ayse@example.com")).toBe(false);
    expect(JSON.stringify(await ports.log.readAll({ limit: 1000 }))).not.toContain("ayse@");
    expect((await fetch(`${issuer}/me`, { headers: { authorization: `Bearer ${token.access_token}` } })).status).toBeGreaterThanOrEqual(400);
  });

  it("admits addresses of the allowed domain on their first sign-in", async () => {
    const browser = new Browser(issuer);
    const { uid } = await startSignIn(browser);
    await browser.go(`/interaction/${uid}/email`, { form: { email: "yeni@example.com" } });
    expect((await identity.people.get("yeni@example.com"))?.status).toBe("admitted");
    expect(linkOf("yeni@example.com")).toMatch(`/interaction/${uid}/link/`);
  });

  it("admits an admin on their first sign-in, also when their address already waits as a request", async () => {
    // given an address that asked before it became an admin
    expect(await identity.people.requestLink("chef@example.net", "u1", "atlas")).toBe("requested");
    // when the identity service runs with that address among its admins
    const again = await createIdentity(
      ports,
      defineIdentity({
        issuer,
        name: "Accounts",
        mailFrom: "Accounts <no-reply@example.com>",
        clients: [{ id: "atlas", redirectUris: [REDIRECT] }],
        apps: { atlas: { roles: ["leser"], scopes: [] } },
        admission: { allow: [], admins: ["admin@example.com", "Chef@example.net"] },
      }),
    );
    // then the admin gets a link, and so does a new admin address
    expect(await again.people.requestLink("chef@example.net", "u2", "atlas")).toBe("sent");
    expect((await again.people.get("chef@example.net"))?.status).toBe("admitted");
    expect(await again.people.requestLink("admin@example.com", "u3", "atlas")).toBe("sent");
  });

  it("answers an unknown address the same, sends it nothing and tells the admins once", async () => {
    const browser = new Browser(issuer);
    const { uid } = await startSignIn(browser);
    const answer = await browser.go(`/interaction/${uid}/email`, { form: { email: "fremd@example.org" } });
    await browser.go(`/interaction/${uid}/email`, { form: { email: "fremd@example.org" } });
    expect(answer.text).toContain("Wenn die Adresse zugelassen ist");
    expect(mail().sent.filter((m) => m.to.includes("fremd@example.org"))).toEqual([]);
    expect(mail().sent.filter((m) => m.to.includes("admin@example.com")).map((m) => m.subject)).toEqual(["Accounts: request from fremd@example.org"]);

    await identity.people.admit("fremd@example.org");
    await browser.go(`/interaction/${uid}/email`, { form: { email: "fremd@example.org" } });
    expect(linkOf("fremd@example.org")).toContain(`/interaction/${uid}/link/`);
  });

  it("refuses a link opened in another browser, an expired one and an invalid address", async () => {
    const browser = new Browser(issuer);
    const { uid } = await startSignIn(browser);
    expect((await browser.go(`/interaction/${uid}/email`, { form: { email: "kein-mail" } })).text).toContain("keine gültige E-Mail-Adresse");

    await browser.go(`/interaction/${uid}/email`, { form: { email: "ayse@example.com" } });
    const link = linkOf("ayse@example.com");
    expect((await new Browser(issuer).go(link, { method: "POST" })).text).toContain("im selben Browser");

    const later = Date.now() + 16 * 60_000;
    vi.spyOn(ports.clock, "now").mockReturnValue(new Date(later));
    expect(await identity.people.useLink(link.split("/").at(-1)!, uid)).toEqual({ error: "expired" });
  });

  it("says so when the sign-in mail cannot go out, and the form can be sent again", async () => {
    const browser = new Browser(issuer);
    const { uid } = await startSignIn(browser);
    vi.spyOn(console, "error").mockImplementation(() => {});
    const send = vi.spyOn(mail(), "send").mockRejectedValueOnce(new Error("Connection timeout"));
    const failed = await browser.go(`/interaction/${uid}/email`, { form: { email: "ayse@example.com" } });
    expect(failed.status).toBe(503);
    expect(failed.text).toContain("konnte gerade nicht gesendet werden");
    expect(failed.text).toContain(`action="/interaction/${uid}/email"`);
    send.mockRestore();
    expect((await browser.go(`/interaction/${uid}/email`, { form: { email: "ayse@example.com" } })).text).toContain("Wenn die Adresse zugelassen ist");
  });

  /** The whole sign-in of an address, as an app does it; returns the tokens. */
  async function signIn(email: string) {
    const browser = new Browser(issuer);
    const { uid, verifier } = await startSignIn(browser);
    await browser.go(`/interaction/${uid}/email`, { form: { email } });
    const done = await browser.follow(linkOf(email), { method: "POST" });
    const code = new URL(done.location!).searchParams.get("code")!;
    return fetch(`${issuer}/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: REDIRECT, client_id: "atlas", code_verifier: verifier }),
    }).then((r) => r.json() as Promise<{ access_token: string }>);
  }

  const call = (path: string, accessToken: string | undefined, body: unknown = {}) =>
    fetch(`${issuer}/api/${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}) },
      body: JSON.stringify(body),
    });

  it("gives an AI a personal token that a service checks, until it is revoked", async () => {
    await identity.people.admit("ayse@example.com");
    await identity.people.grant("ayse@example.com", "atlas", ["uebersetzer"]);
    const { access_token } = await signIn("ayse@example.com");

    const created = await call("tokens", access_token, { app: "atlas", scopes: ["translate"], name: "Claude" });
    expect(created.status).toBe(201);
    const { id, token } = (await created.json()) as { id: string; token: string };
    expect(token).toMatch(/^fc_/);
    expect((await call("tokens", access_token, { app: "atlas", scopes: ["delete-everything"] })).status).toBe(422);
    expect((await call("tokens", undefined, { app: "atlas", scopes: [] })).status).toBe(401);

    const atlas = identityAuthenticator({ issuer, app: "atlas", cacheSeconds: 0 });
    const as = (bearer: string) => atlas.authenticate(new Request("http://atlas/api", { headers: { authorization: `Bearer ${bearer}` } }));
    const person = await identity.people.get("ayse@example.com");
    expect(await as(token)).toEqual({ id: person!.id, origin: "ai", token: id, email: "ayse@example.com", roles: ["uebersetzer"], scopes: ["translate"] });
    expect(await as(access_token)).toMatchObject({ id: person!.id, origin: "person", roles: ["uebersetzer"], scopes: [] });
    expect(await identityAuthenticator({ issuer, app: "beacon", cacheSeconds: 0 }).authenticate(new Request("http://x", { headers: { authorization: `Bearer ${token}` } }))).toBeUndefined();
    expect(await as(token.slice(0, -1) + (token.endsWith("A") ? "B" : "A"))).toBeUndefined();

    expect((await fetch(`${issuer}/api/tokens/mine`, { headers: { authorization: `Bearer ${access_token}` } }).then((r) => r.json()))[0]).toMatchObject({ id, name: "Claude" });
    expect((await call(`tokens/${id}/revoke`, access_token)).status).toBe(204);
    expect(await as(token)).toBeUndefined();
  });

  it("lets only admins admit, decline and give roles", async () => {
    await identity.people.admit("ayse@example.com");
    const ayse = await signIn("ayse@example.com");
    const admin = await signIn("admin@example.com");
    const browser = new Browser(issuer);
    const { uid } = await startSignIn(browser);
    await browser.go(`/interaction/${uid}/email`, { form: { email: "fremd@example.org" } });

    expect((await fetch(`${issuer}/api/people`, { headers: { authorization: `Bearer ${ayse.access_token}` } })).status).toBe(403);
    const requests = await fetch(`${issuer}/api/people?status=requested`, { headers: { authorization: `Bearer ${admin.access_token}` } }).then((r) => r.json());
    expect(requests.map((p: { email: string }) => p.email)).toEqual(["fremd@example.org"]);
    expect((await call("people/admit", admin.access_token, { email: "fremd@example.org" })).status).toBe(200);
    expect((await call("people/grant", admin.access_token, { email: "fremd@example.org", app: "atlas", roles: ["leser"] })).status).toBe(200);
    expect((await identity.people.get("fremd@example.org"))).toMatchObject({ status: "admitted", roles: { atlas: ["leser"] } });
  });

  const authorize = (browser: Browser, client: string, redirect: string) =>
    browser.go(`/auth?${new URLSearchParams({ client_id: client, response_type: "code", scope: "openid", redirect_uri: redirect, code_challenge: "a".repeat(43), code_challenge_method: "S256", state: "s" })}`);

  it("registers an app at runtime: its client signs in, its roles can be given, and it is removed again", async () => {
    const studio = "https://studio.example.com/anmelden/zurueck";
    const admin = { id: "p-admin", origin: "person" as const };
    await identity.apps.register({ id: "studio", redirectUris: [studio], postLogoutRedirectUris: ["https://studio.example.com"], roles: ["editor"], scopes: ["read"] }, admin);
    expect(await identity.apps.list()).toEqual([
      expect.objectContaining({ id: "atlas", roles: ["pruefer", "uebersetzer", "leser"], fixed: true }),
      expect.objectContaining({ id: "studio", redirectUris: [studio], roles: ["editor"], scopes: ["read"], fixed: false }),
    ]);
    expect((await authorize(new Browser(issuer), "studio", studio)).status).toBe(303);
    // a redirect it did not register is refused
    expect((await authorize(new Browser(issuer), "studio", "https://evil.example.org/cb")).status).toBe(400);
    await identity.people.admit("ayse@example.com");
    await identity.people.grant("ayse@example.com", "studio", ["editor"]);
    await expect(identity.people.grant("ayse@example.com", "studio", ["leser"])).rejects.toThrow(/Unknown roles/);
    // changed again: the new redirect and roles count
    await identity.apps.register({ id: "studio", redirectUris: [studio, "https://studio.example.org/cb"], roles: ["editor", "viewer"] }, admin);
    expect((await authorize(new Browser(issuer), "studio", "https://studio.example.org/cb")).status).toBe(303);
    await identity.people.grant("ayse@example.com", "studio", ["viewer"]);
    await expect(identity.apps.register({ id: "atlas", redirectUris: [REDIRECT], roles: [] }, admin)).rejects.toThrow(/is configured/);
    await expect(identity.apps.register({ id: "Bad App", redirectUris: [studio], roles: [] }, admin)).rejects.toThrow(/valid name/);
    await expect(identity.apps.register({ id: "studio-two", redirectUris: ["javascript:alert(1)"], roles: [] }, admin)).rejects.toThrow(/valid address/);
    await identity.apps.remove("studio", admin);
    expect((await authorize(new Browser(issuer), "studio", studio)).status).toBe(400);
    await expect(identity.apps.remove("atlas", admin)).rejects.toThrow(/is configured/);
  });

  it("lists the people of an app and sets their access to it in one step", async () => {
    const people = identity.people;
    await people.access("neu@example.org", "atlas", ["leser"]);
    await people.access("ayse@example.com", "atlas", ["pruefer", "leser"]);
    expect(await people.get("neu@example.org")).toMatchObject({ status: "admitted", roles: { atlas: ["leser"] } });
    expect((await people.ofApp("atlas")).map((p) => [p.email, p.roles])).toEqual([
      ["ayse@example.com", ["pruefer", "leser"]],
      ["neu@example.org", ["leser"]],
    ]);
    // no roles: no longer a person of the app, still admitted
    await people.access("neu@example.org", "atlas", []);
    expect((await people.ofApp("atlas")).map((p) => p.email)).toEqual(["ayse@example.com"]);
    expect(await people.get("neu@example.org")).toMatchObject({ status: "admitted" });
  });

  it("lets admins and the platform manage apps and access, nobody else", async () => {
    const { api } = identity;
    const someone = { actor: { id: "p-someone", origin: "person" as const } };
    const input = { id: "studio", redirectUris: ["https://studio.example.com/cb"], roles: ["editor"] };
    await expect(api.apps.register.handle(api.apps.register.input.parse(input), someone)).rejects.toThrow(/Only for admins/);
    await expect(api.people.access.handle({ email: "a@example.org", app: "atlas", roles: ["leser"] }, someone)).rejects.toThrow(/Only for admins/);
    await expect(api.people.ofApp.handle({ app: "atlas" }, someone)).rejects.toThrow(/Only for admins/);
    // through the runtime API: the platform has checked who may (forecode.dev: the app's leads)
    const platform = { ...someone, platform: true };
    await api.apps.register.handle(api.apps.register.input.parse(input), platform);
    await api.people.access.handle({ email: "a@example.org", app: "studio", roles: ["editor"] }, platform);
    expect(await api.people.ofApp.handle({ app: "studio" }, platform)).toEqual([expect.objectContaining({ email: "a@example.org", roles: ["editor"] })]);
    expect((await api.apps.list.handle({}, platform)).map((a) => a.id)).toEqual(["atlas", "studio"]);
  });

  it("refuses roles an app does not have", async () => {
    await identity.people.admit("ayse@example.com");
    await expect(identity.people.grant("ayse@example.com", "atlas", ["kaiser"])).rejects.toThrow(/Unknown roles/);
    await expect(identity.people.grant("ayse@example.com", "nope", [])).rejects.toThrow(/not configured/);
  });
});
