# @forecode/core

The ports of a forecode service and its data API.

A service uses only these, never a technology; an adapter (`@forecode/memory`, `@forecode/local`,
`@forecode/kubernetes`, later `@forecode/aws`) turns them into the technology of its target.

- **Data by access pattern:** `defineCollection` with partition key, sort key and secondary indexes;
  `get`, `put` with expected versions, `query` by key conditions with cursors. PostgreSQL on Kubernetes,
  DynamoDB on AWS: the same calls.
- **Event log:** append-only, versions per stream, global positions; `execute` (load, decide, append),
  `Projector` for read models, history from the log.
- **Ports:** `Store`, `EventLog`, `EventBus`, `ObjectStorage`, `Mail`, `Secrets`, `Authenticator`, `Clock`, `Ids`.
- **`defineService`:** what a service needs, by meaning (`uses: { database, mail }`), for every target.

```ts
const readings = defineCollection<Reading>({
  name: "reading",
  key: (r) => ({ pk: `reading#${r.id}` }),
  indexes: { byOwner: (r) => ({ pk: `owner#${r.owner}`, sk: r.createdAt }) },
});
const mine = await ports.store.collection(readings).query({ index: "byOwner", pk: `owner#${id}`, order: "desc" });
```

Part of [forecode](https://github.com/innothinq/forecode): write the domain, forecode does the rest. Apache-2.0.
