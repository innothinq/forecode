# @forecode/next

One use case as a Next.js route handler: checked input, a known caller, and errors as the right status.

```sh
npm install @forecode/next@next zod@4
```

```ts
// app/api/notes/route.ts
import { route } from "@forecode/next";
import { z } from "zod";

export const POST = route({
  input: z.object({ title: z.string().min(1) }),
  actor: async (request) => findCaller(request), // yours, or one of @forecode/auth
  status: 201,
  handle: async ({ title }, { actor }) => ({ id: await app.create(title, actor!) }),
});
```

| Status | When |
| --- | --- |
| 400 | the input is wrong |
| 401 | nobody is signed in (`requireActor: false` lets anyone call) |
| 403, 404, 409, 422 | `ForbiddenError`, `NotFoundError`, `ConcurrencyError`, `RuleError` of `@forecode/core` |

For a whole API, with MCP tools and a client, use [`@forecode/api`](https://www.npmjs.com/package/@forecode/api) instead.

## About forecode

[forecode](https://github.com/innothinq/forecode) is a TypeScript framework for small services: write the domain, forecode
does the rest. Start with its [quick start](https://github.com/innothinq/forecode#quick-start). It is in alpha; `@next` installs the
current version. Apache-2.0.
