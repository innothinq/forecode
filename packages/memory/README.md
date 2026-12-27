# @forecode/memory

Every port of a forecode service in memory. This is why use-case tests take milliseconds.

You rarely install it yourself: `testPorts()` of [`@forecode/runtime`](https://www.npmjs.com/package/@forecode/runtime) and
`forecode test` use it. Directly, it lets a test set the clock and read the mail:

```sh
npm install -D @forecode/memory@next
```

```ts
import { FixedClock, memoryPorts } from "@forecode/memory";

const ports = memoryPorts({ clock: new FixedClock() });
```

| | |
| --- | --- |
| `FixedClock` | a clock the test moves |
| `MemoryMail` | keeps what was sent |
| `MemorySecrets` | secrets the test gives |

It passes the same [conformance suites](https://www.npmjs.com/package/@forecode/conformance) as the adapter on PostgreSQL.

## About forecode

[forecode](https://github.com/innothinq/forecode) is a TypeScript framework for small services: write the domain, forecode
does the rest. Start with its [quick start](https://github.com/innothinq/forecode#quick-start). It is in alpha; `@next` installs the
current version. Apache-2.0.
