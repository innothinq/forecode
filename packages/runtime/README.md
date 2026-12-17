# @forecode/runtime

Picks the adapter for where a service runs.

```ts
const ports = await createPorts(); // FORECODE_ADAPTER: memory | local | kubernetes | <name>
```

`memory` and `local` for tests and the laptop, `kubernetes` in the cluster, any other name loads
`@forecode/<name>`. `testPorts()` gives fresh ports per test, in memory or on the local adapter.

Part of [forecode](https://github.com/innothinq/forecode): write the domain, forecode does the rest. Apache-2.0.
