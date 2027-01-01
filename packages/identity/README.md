# @forecode/identity

A sign-in service of your own: people sign in with a link by mail, without passwords. It is an OpenID Connect issuer, so any
app that speaks OIDC can use it.

- **Who gets in:** addresses and domains you allow; anyone else asks, and an admin admits or declines.
- **Roles per app**, given by admins.
- **AI agents connect by OAuth:** with a link, a sign-in and a consent; nobody copies a token.
- **Personal tokens** for AIs and scripts: for one app, with scopes, expiring and revocable.

```sh
npm install @forecode/identity @forecode/runtime
```

```ts
import { defineIdentity, serveIdentity } from "@forecode/identity";
import { createPorts } from "@forecode/runtime";

await serveIdentity(await createPorts(), defineIdentity({
  issuer: "https://id.example.org",
  name: "Example",
  mailFrom: "Example <no-reply@example.org>",
  clients: [{ id: "app", redirectUris: ["https://app.example.org/auth/callback"] }],
  apps: { app: { roles: ["admin", "reader"], scopes: ["read"] } },
  admission: { allow: ["@example.org"], admins: ["admin@example.org"] },
}));
```

It needs a database, mail and three secrets, by name: `signing-keys`, `cookie-keys` and `mail-url`.

## Sign-in and tokens

Admins and allowed addresses (`allow`: addresses, `@domain`s or `*`) are admitted on their first
sign-in; any other address becomes a request that an admin admits or declines. Links are valid 15
minutes and once, sign in only by a button (mail scanners open links), and answer
unknown addresses like known ones. Personal tokens are for one app and some scopes, shown once, stored
hashed, expiring and revocable.

## AI agents

Give an app its MCP address, and agents such as Claude connect with that link alone:

```ts
apps: { app: { roles: ["reader"], scopes: ["read", "write"], mcp: { url: "https://app.example.org/mcp", scopes: { read: "See what you see", write: "Make changes as you" } } } }
```

The agent registers itself; the person signs in, sees its name, where it returns and what it asks for, and allows all or
part of it, for 90 days. To the app it is the person's AI (`origin: "ai"`), never the person. Connections are in
`tokens.mine`, and `tokens.revoke` ends one at once. The app says where to sign in: it answers a call without a token with
401 and `WWW-Authenticate: Bearer resource_metadata="https://app.example.org/.well-known/oauth-protected-resource/mcp"`, and
serves there `{ "resource": "https://app.example.org/mcp", "authorization_servers": ["https://id.example.org"] }`.

## Apps at runtime

The configured apps are fixed; more are registered at runtime (`apps.register`: where they return
after signing in and out, their roles and scopes) and removed again. Admins manage apps and access
(`people.access`: an address with its roles in one app; `people.ofApp`: who has which). So does the
platform that runs the identity, through the runtime API, once the service serves it:

```ts
const ports = await createPorts();
await serveIdentity(ports, config, { runtime: (api) => runtime({ service, api, ports }) });
```

forecode.dev decides there who may: the leads of an app manage its people.

## As an image, without code

Configuration only: the image of [`Dockerfile`](Dockerfile) (built at the root of the repository)
runs `src/main.ts`, which reads the configuration as JSON from `FORECODE_IDENTITY`, in the shape
`defineIdentity` takes (a CLI identity's configuration, `JSON.stringify`ed, is one), and serves the
runtime API. Its fixed apps may be none; the platform registers those it connects.

## About forecode

[forecode](https://github.com/innothinq/forecode) is a TypeScript framework for small services: write the domain, forecode
does the rest. Start with its [quick start](https://github.com/innothinq/forecode#quick-start). It is in beta. Apache-2.0.
