import { describe, expect, it } from "vitest";
import { browserSignIn } from "./index.ts";

const issuer = "https://id.example.com";

/** An identity that knows the code `c1` and one person with these roles in the app `club`. */
function identity(roles: string[]) {
  const asked: URLSearchParams[] = [];
  const fetch = async (request: Request): Promise<Response> => {
    const { pathname } = new URL(request.url);
    if (pathname === "/.well-known/openid-configuration") return Response.json({ authorization_endpoint: `${issuer}/auth`, token_endpoint: `${issuer}/token` });
    if (pathname === "/token") {
      const body = new URLSearchParams(await request.text());
      asked.push(body);
      return body.get("code") === "c1" ? Response.json({ access_token: "t1", expires_in: 600 }) : new Response("", { status: 400 });
    }
    if (request.headers.get("authorization") !== "Bearer t1") return new Response("", { status: 401 });
    return Response.json({ sub: "p1", email: "ada@example.com", roles: { club: roles, other: ["admin"] } });
  };
  return { fetch, asked };
}

const behindProxy = { "x-forwarded-host": "club.example.com", "x-forwarded-proto": "https" };
const ask = (path: string, cookie = "") => new Request(`http://0.0.0.0:3000${path}`, { headers: { ...behindProxy, cookie } });
const cookies = (response: Response) => response.headers.getSetCookie().map((c) => c.split(";")[0]!);

async function signIn(roles: string[], { to = "", code = "c1", state }: { to?: string; code?: string; state?: string } = {}) {
  const { fetch, asked } = identity(roles);
  const app = browserSignIn({ issuer, app: "club", fetch });
  const started = await app.start(ask(`/sign-in${to}`));
  const url = new URL(started.headers.get("location")!);
  const back = await app.finish(ask(`/auth/callback?code=${code}&state=${state ?? url.searchParams.get("state")}`, cookies(started)[0]));
  return { app, url, started, back, asked, session: cookies(back).find((c) => c.startsWith("fc_session=t")) };
}

describe("browser sign-in", () => {
  it("leads to the identity and back to the page, with PKCE and the app's public address", async () => {
    const { app, url, started, back, asked, session } = await signIn(["member"], { to: "?to=/dates?month=5" });
    expect(url.origin + url.pathname).toBe(`${issuer}/auth`);
    expect(Object.fromEntries(url.searchParams)).toMatchObject({ client_id: "club", redirect_uri: "https://club.example.com/auth/callback", code_challenge_method: "S256" });
    expect(started.headers.getSetCookie()[0]).toMatch(/HttpOnly; SameSite=Lax; Secure$/);
    expect(asked[0]!.get("code_verifier")).toMatch(/^[\w-]{43}$/);
    expect(back.headers.get("location")).toBe("https://club.example.com/dates?month=5");
    expect(await app.person(ask("/", session))).toMatchObject({ id: "p1", email: "ada@example.com", roles: ["member"], origin: "person" });
    expect(await app.person(ask("/"))).toBeUndefined();
    expect(cookies(app.end(ask("/sign-out")))).toEqual(["fc_session="]);
  });

  it("keeps out who has no role in the app, also with a role in another", async () => {
    const { app, back, session } = await signIn([]);
    expect(back.headers.get("location")).toBe("https://club.example.com/?sign-in=no-access");
    expect(session).toBeUndefined();
    expect(await app.person(ask("/", "fc_session=t1"))).toBeUndefined();
  });

  it("refuses a foreign state and a refused code", async () => {
    const forged = await signIn(["member"], { state: "forged" });
    expect([forged.back.headers.get("location"), forged.session, forged.asked.length]).toEqual(["https://club.example.com/?sign-in=failed", undefined, 0]);
    const refused = await signIn(["member"], { code: "c2" });
    expect([refused.back.headers.get("location"), refused.session]).toEqual(["https://club.example.com/?sign-in=failed", undefined]);
  });

  it("returns to pages of the app only", async () => {
    for (const to of ["//evil.example", "https://evil.example", "/\\evil.example", "/%0a"]) {
      const { back } = await signIn(["member"], { to: `?to=${to}` });
      expect(new URL(back.headers.get("location")!).origin).toBe("https://club.example.com");
    }
  });

  it("lets nobody in until an identity service is connected, and says so", async () => {
    const app = browserSignIn({ fetch: async () => new Response("", { status: 500 }) });
    expect(app.connected).toBe(false);
    expect((await app.start(ask("/sign-in"))).headers.get("location")).toBe("https://club.example.com/?sign-in=not-connected");
    expect(await app.person(ask("/", "fc_session=t1"))).toBeUndefined();
    const down = browserSignIn({ issuer, app: "club", fetch: async () => new Response("", { status: 500 }) });
    expect((await down.start(ask("/sign-in"))).headers.get("location")).toBe("https://club.example.com/?sign-in=unavailable");
  });
});
