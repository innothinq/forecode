import { describe, expect, it } from "vitest";
import { defineIdentity, identityConfigFrom } from "./index.ts";

describe("identity: configuration only, as the platform gives it", () => {
  const cli = defineIdentity({
    issuer: "https://kimlik.example.org",
    name: "Kimlik",
    mailFrom: "Kimlik <no-reply@example.org>",
    clients: [{ id: "dersler", redirectUris: ["https://dersler.example.org/giris/donus"], postLogoutRedirectUris: ["https://dersler.example.org"] }],
    apps: { dersler: { roles: ["preparer", "reader"], scopes: ["read"] } },
    tokenPrefix: "kmk",
    admission: { admins: ["admin@example.org"], allow: ["@example.org"] },
    secrets: { signingKeys: "signing-keys", cookieKeys: "cookie-keys" },
  });

  it("reads the configuration of a CLI identity (defineIdentity) as JSON, unchanged", () => {
    expect(identityConfigFrom(JSON.stringify(cli))).toEqual(cli);
  });

  it("starts without fixed apps: the platform registers them at runtime", () => {
    const config = identityConfigFrom(JSON.stringify({ issuer: "https://id.example.org/", name: "Id", mailFrom: "Id <no-reply@example.org>", admission: { admins: ["a@example.org"] } }));
    expect(config).toMatchObject({ issuer: "https://id.example.org", clients: [], admission: { admins: ["a@example.org"] } });
  });

  it("refuses a configuration that is not one, saying what is wrong", () => {
    expect(() => identityConfigFrom(undefined)).toThrow(/FORECODE_IDENTITY/);
    expect(() => identityConfigFrom("{")).toThrow(/JSON/);
    expect(() => identityConfigFrom(JSON.stringify({ ...cli, issuer: "nope" }))).toThrow(/issuer/);
    expect(() => identityConfigFrom(JSON.stringify({ ...cli, admission: { admins: [] } }))).toThrow(/admin/);
    expect(() => identityConfigFrom(JSON.stringify({ ...cli, clients: [{ id: "x", redirectUris: ["https://x.example.org"], secret: 42 }] }))).toThrow(/secret/);
  });
});
