# @forecode/api

Describe a function once and get an HTTP route, a tool for AI assistants (MCP) and a typed client.

```sh
npm install @forecode/api@next zod@4
```

```ts
import { contract, createClient, defineApi, fn, handler, mcp } from "@forecode/api";
import { z } from "zod";

const titles = new Map<string, string>();

export const api = defineApi({
  notes: {
    create: fn({
      public: true, // without it a caller is needed
      description: "Creates a note with a title",
      input: z.object({ title: z.string().min(1) }),
      handle: async ({ title }) => {
        const id = crypto.randomUUID();
        titles.set(id, title);
        return { id };
      },
    }),
    get: fn({
      public: true,
      description: "The title of a note",
      input: z.object({ id: z.string() }),
      handle: async ({ id }) => ({ title: titles.get(id) ?? null }),
    }),
  },
});

export const http = handler(api);                  // POST /api/notes, GET /api/notes/{id}
export const tools = mcp(api, { name: "notes" });  // notes_create, notes_get

const client = createClient<typeof api>(contract(api), { baseUrl: "https://notes.example.com" });
const { id } = await client.notes.create({ title: "Hello" });
```

`http` and `tools` take a web `Request` and return a `Response`. They fit Next.js, Hono, Bun, Deno or a small Node server.
In Next.js:

```ts
// app/api/[...path]/route.ts
export const { GET, POST, PATCH, PUT, DELETE } = routes(handler(api));

// app/mcp/route.ts
export const POST = mcp(api, { name: "notes" });
```

## Names decide the route

| Name begins with | HTTP | MCP |
| --- | --- | --- |
| `get`, `list`, `find`, `search`, `mine`, `history`, `count` | `GET` | read-only |
| `delete`, `remove` | `DELETE` | destructive |
| anything else | `POST` | changes |

An `id` in the input goes into the path; `http: { method, path }` overrides. The Zod input checks every call and becomes the
JSON schema of the MCP tool.

## Callers and errors

Pass `actor: (request) => …` to `handler` and `mcp` to say who calls; [`@forecode/auth`](https://www.npmjs.com/package/@forecode/auth)
has ready ones. Without a caller only functions marked `public` answer, others give 401. The errors of `@forecode/core` become
403, 404, 409 and 422, and for an AI a tool error it can read.

## About forecode

[forecode](https://github.com/innothinq/forecode) is a TypeScript framework for small services: write the domain, forecode
does the rest. Start with its [quick start](https://github.com/innothinq/forecode#quick-start). It is in alpha; `@next` installs the
current version. Apache-2.0.
