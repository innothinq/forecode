# @forecode/conformance

Test suites that say what a port of forecode must do. If you write an adapter, for another database or storage, it is right
when it passes them.

```sh
npm install -D @forecode/conformance@next vitest
```

```ts
import { storeSuite } from "@forecode/conformance";
import { MemoryStore } from "@forecode/memory"; // your store here

storeSuite("my store", async () => ({ subject: new MemoryStore(), close: async () => {} }));
```

| Suite | Port |
| --- | --- |
| `storeSuite` | `Store`: collections, versions, ranges, cursors |
| `eventLogSuite` | `EventLog`: order, versions without gaps, conflicts |
| `storageSuite` | `ObjectStorage` |
| `eventBusSuite` | `EventBus`: durable consumers, a message tried again |

An adapter package named `@forecode/<name>` that exports `createPorts` is loaded with `FORECODE_ADAPTER=<name>`.

## About forecode

[forecode](https://github.com/innothinq/forecode) is a TypeScript framework for small services: write the domain, forecode
does the rest. Start with its [quick start](https://github.com/innothinq/forecode#quick-start). It is in alpha; `@next` installs the
current version. Apache-2.0.
