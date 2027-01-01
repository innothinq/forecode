# forecode

[![npm](https://img.shields.io/npm/v/@forecode/core?label=%40forecode%2Fcore)](https://www.npmjs.com/package/@forecode/core)
[![Licence: Apache-2.0](https://img.shields.io/badge/licence-Apache--2.0-blue)](LICENSE)

**Write only the code that matters.**

A member may borrow three books, not four. That is the code that matters. Around it usually goes everything else: an
architecture to agree on, a database, an API, a pipeline, a cluster, and lately a way for AI assistants to use it too.

With forecode, this is the part you write:

```ts
export function borrow(member: Member, book: string): MemberEvent[] {
  if (member.books.length >= 3) throw new RuleError("limit", "Three books at a time. Bring one back first.");
  return [{ type: "member.borrowed", payload: { book } }];
}
```

Give it a name and a description, and the rest follows from it:

- **Everyone gets the same answer.** Your web app calls it over HTTP with a typed client, your AI assistant calls it as a
  tool. Both hear the same when they ask for a fourth book.
- **Nothing is forgotten.** Every change is written to an event log that only grows. A year later you still see who borrowed
  what, and whether it was a person or an AI. What your app reads comes from views built from that log, made for the
  question at hand, and rebuilt when the question changes.
- **The architecture is there.** Rules, use cases and infrastructure have their place from the first file, so a new service
  starts with its first rule, not with a discussion.
- **What every app needs is ready.** Sign-in, roles and permissions, a database, an event bus between services, files, mail,
  secrets and scheduled jobs. Your code asks for them by what they do, and you set up none of them in code.
- **You do not wait.** Tests run in milliseconds and need no Docker, builds use native compilers, and a new version is rolled
  out in seconds without downtime.
- **Where it runs is not in your code.** An adapter connects it to its surroundings: memory for tests, your laptop,
  a Kubernetes cluster. One short file says what the service needs. Coming soon: AWS, where the same code will use native
  services such as DynamoDB, without a change.
- **It stays up to date.** When Next.js fixes a vulnerability, your next deployment has the fix. You do not touch `package.json`.

forecode is a TypeScript framework and a command for small services. It is free and open source.

> **Status: beta.** The stable API is meant to stay as it is until 2.0.0; a change that is still needed is named in the [changelog](CHANGELOG.md).

## Quick start

You need Node 22.18 or later.

```sh
npx @forecode/cli new notes
cd notes
npx @forecode/cli install
npx forecode test          # in memory, in milliseconds
npx forecode test --local  # the same tests on PostgreSQL, in-process
```

You now have a service that works:

```
notes/
  src/domain/notes.ts        the rules: pure functions, no infrastructure
  src/application/notes.ts   the use cases, on ports
  test/notes.test.ts         tests that name the criteria they prove
  specs/README.md            what the service does, as numbered criteria
  forecode.service.ts        what it needs to run
```

## How it works

### 1. Rules

A command looks at the state and answers with events, or refuses. Nothing else happens here.

```ts
// src/domain/notes.ts
export const notesModel: Model<Notes | undefined, NotesEvent> = {
  stream: "notes",
  initial: undefined,
  evolve: (_state, event) => ({ title: event.payload.title }),
};

export function create(state: Notes | undefined, title: string): NotesEvent[] {
  if (state) throw new RuleError("exists", "This note exists already.");
  if (!title.trim()) throw new RuleError("title_required", "Please give a title.");
  return [{ type: "notes.created", payload: { title: title.trim() } }];
}
```

### 2. Use cases

`execute` loads the state from the event log, runs the rule and appends its events. The ports come in as an argument.

```ts
// src/application/notes.ts
export function notes(ports: Ports) {
  return {
    async create(title: string, actor: Actor) {
      const id = ports.ids.next();
      await execute(ports.log, notesModel, id, (s) => create(s, title), { actor, mustExist: false });
      return id;
    },
    get: async (id: string) => (await load(ports.log, notesModel, id)).state,
  };
}
```

### 3. An API

Install [Zod](https://zod.dev) (`npm install zod@4`) and give the use cases names, descriptions and inputs:

```ts
// src/api.ts
export const notesApi = (ports: Ports) => {
  const app = notes(ports);
  return defineApi({
    notes: {
      create: fn({
        description: "Creates a note with a title",
        input: z.object({ title: z.string() }),
        handle: async ({ title }, { actor }) => ({ id: await app.create(title, actor!) }),
      }),
      get: fn({
        public: true, // no sign-in needed
        description: "A note by its ID",
        input: z.object({ id: z.string() }),
        handle: ({ id }) => app.get(id),
      }),
    },
  });
};
```

```ts
const api = notesApi(await createPorts());

handler(api, { actor });               // HTTP: POST /api/notes, GET /api/notes/{id}
mcp(api, { name: "notes", actor });    // MCP tools: notes_create, notes_get

const client = createClient<typeof api>(contract(api), { baseUrl, token });
await client.notes.get({ id });        // typed from the same definition
```

`handler` and `mcp` are functions from a web `Request` to a `Response`, so they fit Next.js, Hono, Bun, Deno or a small
Node server. `actor` finds the caller of a request; see [`@forecode/auth`](packages/auth).

### 4. Run and deploy

```ts
// forecode.service.ts
export default defineService({
  name: "notes",
  routes: ["notes.example.com"],
  uses: { database: true },
});
```

```sh
npx forecode manifests --image ghcr.io/you/notes:1.0.0        # look at what would be deployed
npx forecode deploy --image ghcr.io/you/notes:1.0.0           # a dry run against your cluster
npx forecode deploy --image ghcr.io/you/notes:1.0.0 --apply   # deploy
```

With a `stack` in `forecode.service.ts` (`{ next: 16, react: 19 }`), `deploy` takes the newest minor versions, refuses known
critical or high vulnerabilities, checks the service and builds its image, without a `Dockerfile`; see [`@forecode/cli`](packages/cli#versions).
Without one, or with `--no-build`, it rolls out an image you built. The cluster needs a Gateway API controller, cert-manager and a PostgreSQL to connect to; see
[`@forecode/kubernetes`](packages/kubernetes).

A larger example, with read models and callers, is in [`examples/readings`](examples/readings).

## Names become routes and tools

| Function | HTTP | MCP tool |
| --- | --- | --- |
| `readings.create` | `POST /api/readings` (201) | `readings_create` |
| `readings.get` | `GET /api/readings/{id}` | `readings_get`, read-only |
| `readings.mine` | `GET /api/readings/mine` | `readings_mine`, read-only |
| `readings.addPassage` | `POST /api/readings/{id}/add-passage` | `readings_add_passage` |
| `readings.removePassage` | `DELETE /api/readings/{id}/remove-passage` | `readings_remove_passage`, destructive |

`get list find search mine history count` read, `delete remove` delete, everything else changes. An `id` in the input goes
into the path; `http: { method, path }` overrides the route.

## Commands

| Command | Does |
| --- | --- |
| `forecode new <name>` | creates a service with domain, use case, test and spec |
| `forecode test [--local]` | runs the tests in memory, or on PostgreSQL in-process |
| `forecode watch` | runs the tests on every save |
| `forecode check` | types (with a `tsconfig.json`), tests and spec, before a commit or in CI |
| `forecode spec` | lists criteria without a test and tests of criteria that are gone |
| `forecode dev [--persist]` | runs a Next.js service in memory, or keeps its data in `.forecode/` |
| `forecode install`, `forecode audit`, `forecode upgrade` | newest versions, known vulnerabilities, next major versions |
| `forecode manifests`, `forecode deploy` | renders the Kubernetes manifests; checks, builds and deploys |
| `forecode connect` | registers the service with [forecode.dev](https://forecode.dev), which is optional |

## Packages

Most services need `core`, `runtime`, `api` and the CLI:

```sh
npm install @forecode/core @forecode/runtime @forecode/api zod@4
npm install -D @forecode/cli vitest
```

| Package | What it is for |
| --- | --- |
| [`@forecode/core`](packages/core) | ports, collections, event log, rules, projections, `defineService` |
| [`@forecode/runtime`](packages/runtime) | picks the adapter for where the service runs |
| [`@forecode/api`](packages/api) | HTTP, MCP and a typed client from named functions |
| [`@forecode/cli`](packages/cli) | the `forecode` command |
| [`@forecode/next`](packages/next) | one use case as a Next.js route handler |
| [`@forecode/auth`](packages/auth) | finds the caller: a person, an AI or a service |
| [`@forecode/identity`](packages/identity) | a sign-in service of your own: links by mail, roles, personal tokens |
| [`@forecode/conformance`](packages/conformance) | test suites for adapters you write |

The adapters:

| Adapter | For | Database | Events between services | Files | Mail | Secrets |
| --- | --- | --- | --- | --- | --- | --- |
| [`@forecode/memory`](packages/memory) | tests | in memory | in memory | in memory | kept for the test | given |
| [`@forecode/local`](packages/local) | your laptop | PostgreSQL in-process (PGlite) | in memory | a folder | printed, `.eml` | files |
| [`@forecode/kubernetes`](packages/kubernetes) | a cluster | PostgreSQL | NATS JetStream, through forecode.dev | not yet: in memory, lost on a restart | SMTP | environment |

An adapter for AWS and a port for full-text search are planned; see the [vision](docs/vision.md).

## The rest of the way, if you want it

*forecode.dev is in closed alpha. Stay tuned.*

The framework stands on its own. [forecode.dev](https://forecode.dev) is the place around it for a team: one connected way from
an idea to a running app, so that here too you do only what matters most. Your AI assistant works on the same things as you do,
over one MCP connection.

| | |
| --- | --- |
| **Aim** | a goal you can measure, and the metrics that lead to it, seen as a tree |
| **Find out** | ideas ranked by impact, confidence and ease; interviews and tests, whose results raise or lower that confidence |
| **Decide** | requirements with acceptance criteria, event storming, decision records |
| **Design and build** | every screen in every state, before and after a change, beside the rule that changed; a person approves |
| **Test** | each test names the criterion it proves, so you see what is not covered yet |
| **Release** | feature flags for a group or a share of users, A/B tests, canary releases that your own metrics promote or stop |
| **Host and operate** | address, certificate, database, mail, logs and metrics, and fixes for vulnerable packages |
| **Connect** | sign-in and who may do what, an event bus for your services, calls between them without copied tokens |

**Evidence decides, not the loudest voice.** An idea starts with little confidence and earns more with every interview, test
and launch. After a release you look at the metric it was meant to move: did it? Then the next idea builds on what you learned.

One thread runs through all of it: from a release you get back to the requirement, the interview it came from, and the goal
it serves.

**A vault for personal data.** An event log never forgets, but a person may ask to be forgotten. On forecode.dev, names and
addresses can live in a privacy vault, and events only point to them. Erase the entry, and the history still says what
happened, but no longer to whom. In the data your team and its AI assistants look at, fields you mark as personal show a lock.
Only people who may can open it, after a warning, and each time is recorded. An AI assistant never can.

## Is it for you?

It fits if you write several small services with real rules, want to know who changed what, or want people and AI
assistants to use the same functions.

It does not fit if you need a stable API today, or your service is mostly forms on tables without rules of its own.

## Principles

- **Ports, not globals.** A service gets what it needs as arguments; it imports no database client and reads no environment.
- **The event log first.** Changes are events, appended and never changed. Read models are built from them, and can be rebuilt.
- **Data by fields.** A collection names the fields it is found by; PostgreSQL makes them columns and indexes.
- **The same tests everywhere.** Every adapter passes the same conformance suites.
- **Small services.** Less code to read, for people and for an AI's context.

## Development

To work on forecode itself:

```sh
pnpm install
pnpm test             # all tests, in memory, and the database conformance in-process
pnpm test:local       # the use-case tests on the local adapter too
pnpm typecheck
pnpm build            # dist/ of every package (JavaScript and types)
pnpm forecode help
```

## More

[Changelog](CHANGELOG.md) · [What a version promises](docs/decisions/0008-stability.md) · [Backup and restore](docs/backup.md) ·
[Report a vulnerability](SECURITY.md)

## Licence

Apache-2.0 (see [LICENSE](LICENSE) and [NOTICE](NOTICE)). Contributions need the
[Contributor License Agreement](CLA.md) once; see [CONTRIBUTING](CONTRIBUTING.md).
