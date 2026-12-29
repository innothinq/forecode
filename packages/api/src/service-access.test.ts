import { expect, it } from "vitest";
import { z } from "zod";
import { defineApi, fn, handler, mcp } from "./index.ts";

const api = defineApi({
  readings: {
    mine: fn({ description: "Mine", input: z.object({}), handle: async () => ["a"] }),
    create: fn({ description: "Create", input: z.object({}), handle: async () => ({ id: "1" }) }),
  },
});
const actor = async () => ({ id: "caller", origin: "service" as const, functions: ["readings.mine"] });

it("a service calls only its granted functions over HTTP", async () => {
  const handle = handler(api, { actor });
  expect((await handle(new Request("https://a.example/api/readings/mine"))).status).toBe(200);
  expect((await handle(new Request("https://a.example/api/readings", { method: "POST" }))).status).toBe(403);
});

it("and over MCP", async () => {
  const handle = mcp(api, { name: "x", actor });
  const call = async (name: string) =>
    (await (await handle(new Request("https://a.example/mcp", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: {} } }) }))).json()) as { result: { isError?: boolean } };
  expect((await call("readings_mine")).result.isError).toBeUndefined();
  expect((await call("readings_create")).result.isError).toBe(true);
});

it("an MCP client gets the server's instructions when it connects, if there are any", async () => {
  const connect = async (instructions?: string) => {
    const handle = mcp(api, { name: "x", actor, ...(instructions ? { instructions } : {}) });
    const response = await handle(new Request("https://a.example/mcp", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }) }));
    return ((await response.json()) as { result: { instructions?: string } }).result;
  };
  expect((await connect("Ask first.")).instructions).toBe("Ask first.");
  expect(await connect()).not.toHaveProperty("instructions");
});
