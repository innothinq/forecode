# @forecode/core

The ports of a forecode service and its data API.

A service uses only these, never a technology; an adapter (`@forecode/memory`, `@forecode/local`,
`@forecode/kubernetes`, later `@forecode/aws`) turns them into the technology of its target.

- **Data by fields:** `defineCollection` with a key field and the fields an item is found by, each
  optionally ordered by another; `get`, `put` with expected versions, `find` by one field with ranges
  and cursors. PostgreSQL makes it a table with real columns and indexes, DynamoDB (on AWS) a table
  with a global secondary index per field: the same calls.
- **Event log:** a stream per aggregate with gapless versions (1, 2, 3 …), the write side on every
  target (in DynamoDB: partition = stream, sort = version).
  Append-only, global positions; `execute` (load, decide, append), `Projector` for read models,
  history from the log.
- **Ports:** `Store`, `EventLog`, `EventBus`, `ObjectStorage`, `Mail`, `Secrets`, `Authenticator`, `Clock`, `Ids`.
- **`defineService`:** what a service needs, by meaning (`uses: { database, mail }`), for every target.

```ts
const readings = defineCollection<Reading>({
  name: "reading",
  key: "id",
  indexes: { owner: { order: "createdAt" } },
});
const mine = await ports.store.collection(readings).find({ owner: id }, { order: "desc" });

// PostgreSQL: table reading (id text primary key, owner text, created_at text, data jsonb, version int),
//             index reading_by_owner (owner, created_at, id)
```

Fields are text unless declared (`types: { verse: "number" }`), so every database orders them alike;
a put with another type is refused. Two key fields (`key: ["sura", "verse"]`) keep the items of the
first in the order of the second.

Part of [forecode](https://github.com/innothinq/forecode): write the domain, forecode does the rest. Apache-2.0.
