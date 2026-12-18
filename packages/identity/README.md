# @forecode/identity

Sign-in by link: an OIDC issuer with admission, roles and personal tokens.

A product configures it, forecode runs it:

```ts
await serveIdentity(await createPorts(), defineIdentity({
  issuer: "https://id.example.org",
  name: "Example",
  mailFrom: "Example <no-reply@example.org>",
  clients: [{ id: "app", redirectUris: ["https://app.example.org/auth/callback"] }],
  apps: { app: { roles: ["admin", "reader"], scopes: ["read"] } },
  admission: { allow: ["@example.org"], admins: ["admin@example.org"] },
}));
```

Admins and allowed addresses (`allow`: addresses, `@domain`s or `*`) are admitted on their first
sign-in; any other address becomes a request that an admin admits or declines. Links are valid 15
minutes and once, sign in only by a button (mail scanners open links), and answer
unknown addresses like known ones. Personal tokens are for one app and some scopes, shown once, stored
hashed, expiring and revocable. Secrets by name (`signing-keys`, `cookie-keys`, `mail-url`).

Part of [forecode](https://github.com/innothinq/forecode): write the domain, forecode does the rest. Apache-2.0.
