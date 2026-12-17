# @forecode/api

A service's API as named functions: HTTP, MCP and a typed client.

```ts
export const api = defineApi({
  readings: {
    addPassage: fn({ description: "Adds a passage", input: z.object({ id: z.string(), address: z.string() }), handle }),
  },
});
handler(api, { actor });   // POST /api/readings/{id}/add-passage
mcp(api, { name, actor });  // MCP tool readings_add_passage
createClient<typeof api>(contract(api), { baseUrl, token }).readings.addPassage({ id, address });
```

Verbs map to methods (`get list find search mine history count` read, `delete remove` delete, the rest
changes), an `id` goes into the path, the Zod input becomes the tool's JSON schema.

Part of [forecode](https://github.com/innothinq/forecode): write the domain, forecode does the rest. Apache-2.0.
