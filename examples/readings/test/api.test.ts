import { describe, expect, it } from "vitest";
import { ForbiddenError, RuleError } from "@forecode/core";
import { z } from "zod";
import { contract, createClient, defineApi, fn, handler, mcp } from "@forecode/api";
import { memoryPorts } from "@forecode/memory";
import { readingsApi, type ReadingsApi } from "../src/api.ts";

const api = readingsApi(memoryPorts());
const actor = async (request: Request) => {
  const token = request.headers.get("authorization")?.replace("Bearer ", "");
  if (!token) return undefined;
  const [id, origin] = token.split(":");
  return { id: id!, origin: origin === "ai" ? ("ai" as const) : ("person" as const) };
};
const http = handler(api, { actor });
const client = (token: string) => createClient<ReadingsApi>(contract(api), { baseUrl: "http://local", token, fetch: http });

describe("API mapping", () => {
  it("maps names to routes, tools and hints by simple semantic rules", () => {
    const table = contract(api).map((op) => `${op.method} ${op.path} ${op.tool}${op.readOnly ? " ro" : ""}${op.destructive ? " del" : ""}`);
    expect(table).toEqual([
      "POST /api/readings readings_create",
      "GET /api/readings/{id} readings_get ro",
      "GET /api/readings/mine readings_mine ro",
      "GET /api/readings/{id}/history readings_history ro",
      "POST /api/readings/{id}/add-passage readings_add_passage",
      "POST /api/readings/{id}/move-passage readings_move_passage",
      "DELETE /api/readings/{id}/remove-passage readings_remove_passage del",
    ]);
    const add = contract(api).find((op) => op.name === "addPassage")!;
    expect(add.inputSchema).toMatchObject({ type: "object", properties: { address: { type: "string" } }, required: ["id", "address"] });
  });

  it("serves the typed client over HTTP, with the domain's errors back as the same classes", async () => {
    const ayse = client("ayse");
    const { id } = await ayse.readings.create({ title: "Winter reading" });
    await ayse.readings.addPassage({ id, address: "essays/25/6b#3" });
    await ayse.readings.addPassage({ id, address: "letters/1" });
    await ayse.readings.movePassage({ id, address: "letters/1", to: 0 });
    await ayse.readings.removePassage({ id, address: "essays/25/6b#3" });
    expect((await ayse.readings.get({ id })).passages.map((p) => p.address)).toEqual(["letters/1"]);
    expect((await ayse.readings.mine({})).map((r) => r.id)).toEqual([id]);

    await expect(ayse.readings.addPassage({ id, address: "letters/1" })).rejects.toBeInstanceOf(RuleError);
    await expect(client("mehmet").readings.addPassage({ id, address: "letters/2" })).rejects.toBeInstanceOf(ForbiddenError);
    expect((await http(new Request(`http://local/api/readings/${id}`))).status).toBe(401);
    expect((await http(new Request(`http://local/api/readings/${id}`, { method: "PUT" }))).status).toBe(405);
    expect((await http(new Request(`http://local/api/nothing`))).status).toBe(404);
  });

  it("tells an observer of every call: how long it took, and whether it failed (a refusal does not)", async () => {
    const calls: string[] = [];
    const observed = handler(api, { actor, observe: ({ operation, ms, failed }) => calls.push(`${operation.tool} ${failed} ${ms >= 0}`) });
    const send = (path: string, body: unknown) =>
      observed(new Request(`http://local${path}`, { method: "POST", headers: { authorization: "Bearer ayse" }, body: JSON.stringify(body) }));
    expect((await send("/api/readings", { title: "Observed" })).status).toBe(201);
    expect((await send("/api/readings", { title: 7 })).status).toBe(400);
    expect(calls).toEqual(["readings_create false true", "readings_create false true"]);
  });

  it("serves the same functions as MCP tools for a personal AI", async () => {
    const server = mcp(api, { name: "readings", actor });
    const rpc = async (method: string, params?: unknown) =>
      (await (
        await server(
          new Request("http://local/mcp", {
            method: "POST",
            headers: { authorization: "Bearer ayse:ai" },
            body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
          }),
        )
      ).json()) as { result: any };

    expect((await rpc("initialize")).result.serverInfo.name).toBe("readings");
    const tools = (await rpc("tools/list")).result.tools;
    expect(tools.find((t: any) => t.name === "readings_get").annotations).toEqual({ readOnlyHint: true, destructiveHint: false });

    const created = (await rpc("tools/call", { name: "readings_create", arguments: { title: "Gaye" } })).result;
    const { id } = created.structuredContent;
    await rpc("tools/call", { name: "readings_add_passage", arguments: { id, address: "sualar/5" } });
    const refused = (await rpc("tools/call", { name: "readings_add_passage", arguments: { id, address: "sualar/5" } })).result;
    expect(refused).toMatchObject({ isError: true, content: [{ text: "Diese Stelle ist schon in der Lesung." }] });

    const history = (await rpc("tools/call", { name: "readings_history", arguments: { id } })).result;
    expect(JSON.parse(history.content[0].text).map((h: any) => h.actor.origin)).toEqual(["ai", "ai"]);
  });

  it("reads a query string by the input's types: numbers, booleans and lists", async () => {
    const seen: unknown[] = [];
    const probe = defineApi({
      books: {
        search: fn({
          description: "Echoes its input.",
          input: z.object({ query: z.string(), limit: z.number().int().default(10), exact: z.boolean().default(false), works: z.array(z.string()).optional(), year: z.number().nullable().optional() }),
          handle: async (input) => (seen.push(input), input),
        }),
      },
    });
    const get = (query: string) => handler(probe, { actor })(new Request(`http://local/api/books/search?${query}`, { headers: { authorization: "Bearer ayse" } }));
    expect((await get("query=iman&limit=5&exact=true&works=sozler,lemalar&year=1926")).status).toBe(200);
    expect((await get("query=007&works=sozler&works=mektubat")).status).toBe(200);
    expect((await get(`query=x&works=${encodeURIComponent('["sualar"]')}`)).status).toBe(200);
    expect(await (await get("query=x&limit=many")).json()).toMatchObject({ error: "invalid_input" });
    expect(seen).toEqual([
      { query: "iman", limit: 5, exact: true, works: ["sozler", "lemalar"], year: 1926 },
      { query: "007", limit: 10, exact: false, works: ["sozler", "mektubat"] },
      { query: "x", limit: 10, exact: false, works: ["sualar"] },
    ]);
  });
});
