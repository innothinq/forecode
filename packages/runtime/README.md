# @forecode/runtime

Gives a forecode service its ports for where it runs, so the service itself never knows.

```sh
npm install @forecode/runtime@next
```

```ts
import { createPorts, testPorts } from "@forecode/runtime";

const ports = await createPorts(); // in the service: as FORECODE_ADAPTER says
const fresh = await testPorts();   // in a test: empty ports, nothing on disk
```

| `FORECODE_ADAPTER` | Runs on |
| --- | --- |
| `memory` | memory, for tests and a quick local run |
| `local` | PostgreSQL in-process and folders, for your laptop |
| `kubernetes` | PostgreSQL, NATS and SMTP, in a cluster |
| any other name | the package `@forecode/<name>`, once installed |

`forecode test` and `forecode dev` set it for you.

## The runtime API

The platform that runs a service (forecode.dev) sees it live through its runtime API: functions to
invoke, the event log, read models to browse and migrate, logs and metrics. Every call carries a token
the platform signs for this deployment, this operation and the person or AI acting, valid for a minute;
the service checks it against the platform's public keys and keeps no secret of the platform.

```ts
// src/runtime.ts
export const rt = runtime({
  service,                               // forecode.service.ts
  api: readingsApi(ports),
  ports,
  readModels: [readingModel],            // defineReadModel: versions, snapshot migrations
  sources: { readings: "src/application/readings.ts" },
  roles: { host: ["readings.create"], reader: ["readings.get"] },
});

// app/%5Fforecode/runtime/[operation]/route.ts (Next.js keeps folders starting with _ private)
export const POST = rt.handle;

// app/api/[...path]/route.ts: the metrics of every function
export const { GET, POST, PATCH, PUT, DELETE } = routes(handler(api, { actor, observe: rt.observe }));
```

| Setting | Meaning |
| --- | --- |
| `FORECODE_DEPLOYMENT` | The deployment's ID on the platform, the audience of its tokens. Without it the runtime API answers 404. |
| `FORECODE_PLATFORM` | The platform that may call (`https://forecode.dev`); its keys are at `/.well-known/forecode-runtime-keys`. |
| `FORECODE_REVISION` | The commit the image was built from. |

A token is accepted once; when it names a key the service does not know, the keys are fetched again
(at most every 30 seconds), so rotating the platform's key revokes every old token.

### Read models with versions

```ts
export const readingModel = defineReadModel({
  name: "reading_view",
  collection: readingViews,
  versions: [
    { version: 1, projection: readingProjectionV1 },
    // A step with `up` and `down` migrates the stored items; without them the read model is rebuilt from the log.
    { version: 2, projection: readingProjectionV2, up: (r) => ({ ...r, passageCount: r.passages.length }), down: ({ passageCount, ...r }) => r },
  ],
});
const projector = new Projector(ports.log, ports.store, [readingModel.projection]); // the active version's
```

`migrate` moves a read model to another version: by the snapshot migrations of every step between them
when each has one, else rebuilt at the target from the event log. Run it when the service is quiet:
replicas pick up the new version on their next event.

## About forecode

[forecode](https://github.com/innothinq/forecode) is a TypeScript framework for small services: write the domain, forecode
does the rest. Start with its [quick start](https://github.com/innothinq/forecode#quick-start). It is in alpha; `@next` installs the
current version. Apache-2.0.
