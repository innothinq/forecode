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

The configured apps are fixed; more are registered at runtime (`apps.register`: where they return
after signing in and out, their roles and scopes) and removed again. Admins manage apps and access
(`people.access`: an address with its roles in one app; `people.ofApp`: who has which). So does the
platform that runs the identity, through the runtime API, once the service serves it:

```ts
const ports = await createPorts();
await serveIdentity(ports, config, { runtime: (api) => runtime({ service, api, ports }) });
```

forecode.dev decides there who may: the leads of an app manage its people.

Or configuration only: the image of [`Dockerfile`](Dockerfile) (built at the root of the repository)
runs `src/main.ts`, which reads the configuration as JSON from `FORECODE_IDENTITY`, in the shape
`defineIdentity` takes (a CLI identity's configuration, `JSON.stringify`ed, is one), and serves the
runtime API. Its fixed apps may be none; the platform registers those it connects.

Part of [forecode](https://github.com/innothinq/forecode): write the domain, forecode does the rest. Apache-2.0.
