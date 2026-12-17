# forecode

Write the domain. forecode does the rest.

A service written with forecode holds its domain and its use cases, nothing else. Databases, events,
storage, mail, deployment: each is a **port** the service is given, implemented by an **adapter** that
fits where it runs. The same service, with the same tests, runs in memory on a laptop, on PostgreSQL
and NATS in Kubernetes, and later on DynamoDB and SQS in AWS.

Where it goes: [docs/vision.md](docs/vision.md).

forecode v2 is a kit for small, domain-driven services.
Of the first draft only the idea remains; Tigris, TypeORM, SvelteKit and the global SDK are gone.

## Principles

- **Ports, not globals.** A service is composed with the ports it needs (`readings(ports)`); it imports
  no database client, no `user`, no environment.
- **Data by access pattern.** Collections are declared with their partition key, sort key and
  secondary indexes, as DynamoDB is modelled. PostgreSQL implements the same contract. A query without
  a key needs a read model, denormalised for it.
- **Event log first.** Every change is an event, appended and never changed. Read models are
  projections; history is read from the log; integration events go out from it.
- **Same tests everywhere.** Every port has a conformance suite every adapter must pass. Use cases are
  tested once and run in memory and on PostgreSQL.
- **Infrastructure is a description.** `forecode.service.ts` says what the service needs; forecode
  renders it for the target. The infrastructure repository holds the platform, no service's config.
- **Small services.** Less code per service means less to read, for people and for an AI's context.

## Fast

| | How | Time |
| --- | --- | --- |
| Use-case tests | `forecode test`: in-memory adapters | milliseconds (5 tests of the example: 7 ms) |
| Against PostgreSQL | `forecode test --postgres`: PGlite in-process, no Docker | ~0.4 s per fresh database |
| Local run | `forecode dev`: `next dev` in memory; `--persist` keeps everything in `.forecode/`: `db/` (PGlite), `data/` (what S3 holds), `mail/` (`.eml`), `secrets/` (a file per secret); mail and its links are printed | no containers to start |
| Deployment | `forecode deploy --image …`: manifests from the descriptor to `kubectl` | one command, no chart to maintain |

## Packages

| Package | Contents |
| --- | --- |
| `@forecode/core` | ports (`Store`, `EventLog`, `EventBus`, `ObjectStorage`, `Mail`, `Secrets`, `Clock`, `Ids`), `defineCollection`, aggregates (`load`, `execute`), projections (`Projector`), errors |
| `@forecode/memory` | in-memory adapters for tests and the local run |
| `@forecode/mail` | how mail goes out, by configuration: the secret `mail-url` (`smtps://…` today; another transport is another scheme) |
| `@forecode/identity` | the sign-in service: OIDC issuer (node-oidc-provider) whose only sign-in is a link by mail; admission, roles per app; a product configures it, nothing more |
| `@forecode/auth` | how a service finds its caller: `identityAuthenticator` (personal tokens of AIs by introspection, access tokens by userinfo, cached briefly), `localAuthenticator` for tests and the local run |
| `@forecode/local` | the local run's storage, mail and secrets as folders: objects, an outbox that prints each mail with its links, a file per secret |
| `@forecode/postgres` | `Store` and `EventLog` on PostgreSQL (postgres.js in the cluster, PGlite locally); append-only log enforced by triggers |
| `@forecode/conformance` | the contract of every port as a test suite |
| `@forecode/runtime` | picks the adapters from the environment (`FORECODE_ADAPTER=memory|pglite|postgres`, `FORECODE_DATA_DIR`) |
| `@forecode/api` | a service's API as named functions, mapped by simple semantic rules to HTTP routes, MCP tools and a typed client (the SDK) |
| `@forecode/next` | a use case as a Next.js route handler: validation, caller, error → status |
| `@forecode/deploy` | `defineService` and the Kubernetes manifests (Deployment, Service, HTTPRoute, CronJob) |
| `@forecode/cli` | `forecode test | watch | dev | new | manifests | deploy` |

Planned: adapters for NATS JetStream and S3 (SeaweedFS); then DynamoDB, SQS/EventBridge, S3 and
SES for AWS. Next for identity: the admin and token pages, and the `Authorizer` port on Cedar.

## Identity

A product configures the sign-in; forecode runs it:

```ts
export default defineIdentity({
  issuer: "https://accounts.example.com",
  name: "Accounts",
  mailFrom: "Accounts <no-reply@example.com>",
  clients: [{ id: "atlas", redirectUris: ["https://atlas.example.com/auth/callback"] }],
  apps: { atlas: { roles: ["pruefer", "uebersetzer", "leser"] } },
  admission: { allow: ["@example.com"], admins: ["admin@example.com"] },
  // secrets by name: signing-keys, cookie-keys; mail goes out as the secret mail-url says
});
await serveIdentity(await createPorts(), config);
```

A link is valid 15 minutes and once, signs in only by the button on its page (not when a mail scanner
opens it), and an unknown address gets the same answer as a known one; it becomes a request the
admins are told about. Locally keys are made per run and the mail with the link is printed.

Its API (`@forecode/api`, so also MCP and SDK): `people.list | admit | decline | grant` for admins,
`tokens.create | mine | revoke` for personal tokens of AIs (one app, some scopes, shown once, stored
hashed, expiring, revocable), `tokens.introspect` for the services. A service checks callers with
`@forecode/auth`:

```ts
const auth = identityAuthenticator({ issuer: "https://accounts.example.com", app: "atlas", tokenPrefix: "acc" });
export const POST = mcp(api, { name: "atlas", actor: callerOf(auth) });  // caller: person or AI, roles, scopes
```

## A service

```ts
// src/domain/reading.ts: rules, no infrastructure
export const decide = {
  add(state: Reading | undefined, passage: Passage): ReadingEvent[] {
    if (state?.passages.some((p) => p.address === passage.address)) throw new RuleError("duplicate", "Diese Stelle ist schon in der Lesung.");
    return [{ type: "passage.added", payload: passage }];
  },
};

// src/application/readings.ts: use cases on ports
export function readings(ports: Ports) {
  return {
    addPassage: (id: string, passage: Passage, actor: Actor) =>
      execute(ports.log, readingModel, id, (s) => decide.add(s, passage), { actor }),
  };
}

// app/api/readings/[id]/passages/route.ts: Next.js
export const POST = route({ actor, input: schema, handle: ({ id, ...p }, { actor }) => app.addPassage(id, p, actor!) });

// forecode.service.ts: what the platform runs
export default defineService({ name: "readings", hosts: ["readings.example.com"], uses: { database: true, bus: true } });
```

The complete example is in [`examples/readings`](examples/readings): a reading of passages of
books, with history per person or AI, a read model per owner, and HTTP routes.

## API mapping

A function's name says what it does; forecode maps it once to HTTP, MCP and the client:

| Function | HTTP | MCP tool |
| --- | --- | --- |
| `readings.create` | `POST /api/readings` (201) | `readings_create` |
| `readings.get` | `GET /api/readings/{id}` | `readings_get`, read-only |
| `readings.mine` | `GET /api/readings/mine` | `readings_mine`, read-only |
| `readings.addPassage` | `POST /api/readings/{id}/add-passage` | `readings_add_passage` |
| `readings.removePassage` | `DELETE /api/readings/{id}/remove-passage` | `readings_remove_passage`, destructive |

`get list find search mine history count` read, `delete remove` delete, everything else changes; an
`id` in the input goes into the path; `http: { method, path }` overrides. The Zod input becomes the
JSON schema of the MCP tool and the type of the client:

```ts
export const api = defineApi({ readings: { addPassage: fn({ description, input, handle }) } });
export const { GET, POST, DELETE } = routes(handler(api, { actor }));     // app/api/[...path]/route.ts
export const POST = mcp(api, { name: "readings", actor });                 // app/mcp/route.ts
const sdk = createClient<typeof api>(contract, { baseUrl, token });       // in another service
await sdk.readings.addPassage({ id, address: "essays/25/6b#3" });
```

## Install

```sh
pnpm add @forecode/core @forecode/runtime @forecode/api
pnpm add -D @forecode/cli
```

Node 22.18 or later. Packages are published as `2.0.0-alpha.N` under the npm tag `next` until v2 is stable.

## Licence

Apache-2.0 (see [LICENSE](LICENSE) and [NOTICE](NOTICE)). Contributions need the
[Contributor License Agreement](CLA.md) once; see [CONTRIBUTING](CONTRIBUTING.md).

## Development

```sh
pnpm install
pnpm test             # all tests, in memory and the PostgreSQL conformance on PGlite
pnpm test:postgres    # the use-case tests on PGlite too
pnpm typecheck
pnpm build            # dist/ of every package (JavaScript and types)
pnpm forecode help
```
