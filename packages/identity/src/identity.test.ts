import { createHash, randomBytes } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createRemoteJWKSet, jwtVerify } from "jose";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Ports } from "@forecode/core";
import { MemoryMail } from "@forecode/memory";
import { testPorts } from "@forecode/runtime";
import { createIdentity, defineIdentity, type Identity } from "./index";

const REDIRECT = "http://localhost:9999/callback";

/** A browser: follows nothing by itself, keeps cookies. */
class Browser {
  private readonly cookies = new Map<string, string>();
  constructor(private readonly base: string) {}
  async go(path: string, init: { method?: string; form?: Record<string, string> } = {}) {
    const res = await fetch(new URL(path, this.base), {
      method: init.method ?? (init.form ? "POST" : "GET"),
      redirect: "manual",
      headers: {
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
        apps: { atlas: { roles: ["pruefer", "uebersetzer", "leser"] } },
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

  async function startSignIn(browser: Browser) {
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
    expect(form.text).toContain("Anmeldelink senden");
    return { uid, verifier };
  }

  const linkOf = (to: string) => {
    const sent = mail().sent.filter((m) => m.to.includes(to)).at(-1);
    return new URL(/https?:\/\/\S+/.exec(sent!.text)![0]).pathname;
  };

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
    const history = await ports.log.readStream({ type: "person", id: person!.id });
    expect(history.map((e) => e.type)).toEqual(["person.requested", "person.admitted", "person.roles_granted", "person.signed_in"]);
  });

  it("admits addresses of the allowed domain on their first sign-in", async () => {
    const browser = new Browser(issuer);
    const { uid } = await startSignIn(browser);
    await browser.go(`/interaction/${uid}/email`, { form: { email: "yeni@example.com" } });
    expect((await identity.people.get("yeni@example.com"))?.status).toBe("admitted");
    expect(linkOf("yeni@example.com")).toMatch(`/interaction/${uid}/link/`);
  });

  it("answers an unknown address the same, sends it nothing and tells the admins once", async () => {
    const browser = new Browser(issuer);
    const { uid } = await startSignIn(browser);
    const answer = await browser.go(`/interaction/${uid}/email`, { form: { email: "fremd@example.org" } });
    await browser.go(`/interaction/${uid}/email`, { form: { email: "fremd@example.org" } });
    expect(answer.text).toContain("Wenn die Adresse zugelassen ist");
    expect(mail().sent.filter((m) => m.to.includes("fremd@example.org"))).toEqual([]);
    expect(mail().sent.filter((m) => m.to.includes("admin@example.com")).map((m) => m.subject)).toEqual(["Accounts: Anfrage von fremd@example.org"]);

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

  it("refuses roles an app does not have", async () => {
    await identity.people.admit("ayse@example.com");
    await expect(identity.people.grant("ayse@example.com", "atlas", ["kaiser"])).rejects.toThrow(/Unbekannte Rollen/);
    await expect(identity.people.grant("ayse@example.com", "nope", [])).rejects.toThrow(/nicht konfiguriert/);
  });
});
