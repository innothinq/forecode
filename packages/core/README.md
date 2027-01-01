# @forecode/core

The base of every [forecode](https://github.com/innothinq/forecode) service: the ports it uses, its event log, its data and
its rules. No dependencies, and no word about PostgreSQL, S3 or any other technology.

```sh
npm install @forecode/core @forecode/runtime
```

To start a new service, `npx @forecode/cli new <name>` sets this up for you.

## Rules and events

A model builds its state from events. A command returns new events or throws a `RuleError`; `execute` loads, decides and appends.

```ts
import { execute, load, RuleError, type Model } from "@forecode/core";
import { createPorts } from "@forecode/runtime";

type Counter = { value: number };
type Counted = { type: "counter.added"; payload: { by: number } };

const counter: Model<Counter, Counted> = {
  stream: "counter",
  initial: { value: 0 },
  evolve: (state, event) => ({ value: state.value + event.payload.by }),
};

const add = (by: number) => (state: Counter): Counted[] => {
  if (state.value + by > 10) throw new RuleError("too_much", "At most 10.");
  return [{ type: "counter.added", payload: { by } }];
};

const ports = await createPorts({ adapter: "memory" });
await execute(ports.log, counter, "c1", add(3), {
  actor: { id: "ayse", origin: "person" },
  mustExist: false, // the first event may start the stream; without it an unknown ID is refused
});
(await load(ports.log, counter, "c1")).state; // { value: 3 }
```

Every event keeps who caused it (`person`, `ai` or `service`). Versions in a stream have no gaps, so two changes at the same
time never overwrite each other.

## Data by fields

```ts
import { defineCollection } from "@forecode/core";

type Reading = { id: string; owner: string; title: string; createdAt: string };

const readings = defineCollection<Reading>({
  name: "reading",
  key: "id",
  indexes: { owner: { order: "createdAt" } },
});

const all = ports.store.collection(readings);
await all.put({ id: "r1", owner: "ayse", title: "Essays", createdAt: "2026-12-01" });
await all.find({ owner: "ayse" }, { order: "desc" });
```

On PostgreSQL this is a table with real columns and an index on `(owner, created_at, id)`. Fields are text unless declared
(`types: { verse: "number" }`). Two key fields (`key: ["sura", "verse"]`) keep the items of the first in the order of the second.

## What else is in it

| | |
| --- | --- |
| Ports | `Store`, `EventLog`, `EventBus`, `ObjectStorage`, `Mail`, `Secrets`, `Authenticator`, `Clock`, `Ids` |
| `Projector`, `defineProjection` | read models built from the event log, and rebuilt when needed |
| `relay` | sends events of the log to other services; a message can arrive more than once |
| `versionedLog` | reads events of an earlier form in the newest one: `versionedLog(ports.log, { "note.created": { 2: (p) => ({ title: p.name }) } })` (experimental) |
| `defineService` | says what a service needs (`uses: { database, bus, storage, mail }`), for every target |
| `RuleError`, `NotFoundError`, `ForbiddenError`, `ConcurrencyError` | refusals, which `@forecode/api` answers as 422, 404, 403 and 409 |

## About forecode

[forecode](https://github.com/innothinq/forecode) is a TypeScript framework for small services: write the domain, forecode
does the rest. Start with its [quick start](https://github.com/innothinq/forecode#quick-start). It is in alpha. Apache-2.0.
