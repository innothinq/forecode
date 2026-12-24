import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { anyOf, localAuthenticator, serviceAuthenticator, serviceTokens } from "./index.ts";

const PLATFORM = "https://platform.example";
const enc = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");
let pair: CryptoKeyPair;
let x: string;
let time: number;
let calls: string[];
let api: { id: string; functions: string[]; expiresAt: string } | null;
const clock = { now: () => new Date(time) };

beforeAll(async () => {
  pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
  x = (await crypto.subtle.exportKey("jwk", pair.publicKey)).x!;
});
beforeEach(() => {
  time = Date.parse("2026-12-24T12:00:00Z");
  calls = [];
  api = null;
});

async function sign(over: Record<string, unknown> = {}) {
  const iat = Math.floor(time / 1000);
  const body = `${enc({ alg: "EdDSA", kid: "k1" })}.${enc({ aud: "target", sub: "caller", origin: "service", use: "service", functions: ["readings.mine"], iat, exp: iat + 300, ...over })}`;
  const signature = await crypto.subtle.sign({ name: "Ed25519" }, pair.privateKey, new TextEncoder().encode(body));
  return `${body}.${Buffer.from(signature).toString("base64url")}`;
}

const platform = async (request: Request) => {
  const path = new URL(request.url).pathname;
  calls.push(path);
  if (path.endsWith("runtime-keys")) return Response.json({ keys: [{ kty: "OKP", crv: "Ed25519", x, kid: "k1" }] });
  if (path.endsWith("introspect")) return Response.json({ caller: api });
  const form = await request.formData();
  return form.get("client_secret") === "right" ? Response.json({ access_token: `t${calls.length}`, expires_in: 300 }) : Response.json({}, { status: 401 });
};
const target = () => serviceAuthenticator({ deployment: "target", platform: PLATFORM, fetch: platform, clock });
const bearer = (token: string) => new Request("https://app.example/api", { headers: { authorization: `Bearer ${token}` } });

describe("serviceAuthenticator", () => {
  it("takes a token of the platform for this deployment, with the granted functions", async () => {
    expect(await target().authenticate(bearer(await sign()))).toEqual({ id: "caller", origin: "service", roles: [], scopes: [], functions: ["readings.mine"] });
  });

  it("refuses another audience, an ended token, a changed one and a runtime token", async () => {
    const a = target();
    expect(await a.authenticate(bearer(await sign({ aud: "other" })))).toBeUndefined();
    expect(await a.authenticate(bearer(await sign({ exp: Math.floor(time / 1000) })))).toBeUndefined();
    expect(await a.authenticate(bearer(await sign({ use: undefined, op: "invoke" })))).toBeUndefined();
    const [h, , s] = (await sign()).split(".");
    const forged = enc({ aud: "target", sub: "caller", origin: "service", use: "service", functions: ["readings.delete"], iat: 0, exp: 9e9 });
    expect(await a.authenticate(bearer(`${h}.${forged}.${s}`))).toBeUndefined();
  });

  it("asks the platform whom an API token stands for, at most once a minute and never past its end", async () => {
    api = { id: "tok", functions: ["readings.mine"], expiresAt: new Date(time + 90_000).toISOString() };
    const a = target();
    expect(await a.authenticate(bearer("fcs_abc"))).toEqual(expect.objectContaining({ id: "tok", origin: "service" }));
    await a.authenticate(bearer("fcs_abc"));
    expect(calls).toHaveLength(1);
    api = null;
    time += 61_000;
    expect(await a.authenticate(bearer("fcs_abc"))).toBeUndefined();
  });

  it("leaves other tokens to the next authenticator", async () => {
    const both = anyOf(target(), localAuthenticator({ ada: {} }));
    expect(await both.authenticate(bearer("ada"))).toEqual(expect.objectContaining({ id: "ada", origin: "person" }));
    expect(calls).toEqual([]);
  });
});

describe("serviceTokens", () => {
  it("keeps a token until shortly before it ends, one per target", async () => {
    const tokens = serviceTokens({ deployment: "caller", secret: "right", platform: PLATFORM, fetch: platform, clock });
    const get = tokens.for("target");
    expect(await Promise.all([get(), get()])).toEqual(["t1", "t1"]);
    expect(await tokens.for("other")()).toBe("t2");
    time += 271_000;
    expect(await get()).toBe("t3");
  });

  it("says who can help without a grant, and asks again next time", async () => {
    const get = serviceTokens({ deployment: "caller", secret: "wrong", platform: PLATFORM, fetch: platform, clock }).for("target");
    await expect(get()).rejects.toThrow("ask a lead");
    await expect(get()).rejects.toThrow("ask a lead");
    expect(calls).toHaveLength(2);
  });
});
