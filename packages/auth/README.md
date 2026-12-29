# @forecode/auth

Tells a forecode service who is calling: a signed-in person, an AI with a personal token, or another service.

```sh
npm install @forecode/auth@next
```

```ts
import { callerOf, identityAuthenticator } from "@forecode/auth";
import { handler, mcp } from "@forecode/api";

const actor = callerOf(identityAuthenticator({ issuer: "https://id.example.com", app: "notes" }));

handler(api, { actor });
mcp(api, { name: "notes", actor });
```

A caller has an `id`, an `origin` (`person`, `ai` or `service`), its `roles` in this app and, for a token, its `scopes`.
What a caller may do is a rule of your domain.

| | |
| --- | --- |
| `identityAuthenticator` | people and personal tokens of a [`@forecode/identity`](https://www.npmjs.com/package/@forecode/identity) service. Answers are kept for 60 seconds, so a revoked token works at most that long |
| `browserSignIn()` | sign-in in the browser with that identity service: handlers for `/sign-in`, `/auth/callback` and `/sign-out`, and `person(request)`, who is signed in. Only people with a role in the app get in. forecode.dev sets its two settings when the app is connected; without them nobody gets in |
| `localAuthenticator({ ayse: { roles: ["admin"] } })` | fixed people, for tests and the local run |
| `serviceAuthenticator`, `serviceTokens` | calls between services connected on forecode.dev |
| `anyOf(a, b)` | the first that knows the caller |

## About forecode

[forecode](https://github.com/innothinq/forecode) is a TypeScript framework for small services: write the domain, forecode
does the rest. Start with its [quick start](https://github.com/innothinq/forecode#quick-start). It is in alpha; `@next` installs the
current version. Apache-2.0.
