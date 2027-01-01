import { afterEach, describe, expect, it, vi } from "vitest";
import { ConcurrencyError, ForbiddenError, NotFoundError, RuleError } from "@forecode/core";
import { z } from "zod";
import { route, toResponse } from "./index.ts";

const actor = async (request: Request) => (request.headers.get("authorization") ? { id: "u1", origin: "person" as const } : undefined);
const post = (body?: string, headers: Record<string, string> = { authorization: "x" }) => new Request("http://x/api/r", { method: "POST", ...(body === undefined ? {} : { body }), headers });
afterEach(() => vi.restoreAllMocks());

describe("route", () => {
  it("gives the use case checked input, the caller and the path's parameters", async () => {
    const handle = async (input: { id: string; n: number }, c: { actor?: { id: string }; params: Record<string, string> }) => ({ ...input, by: c.actor?.id, params: c.params });
    const POST = route({ input: z.object({ id: z.string(), n: z.number() }), actor, handle, status: 201 });
    const response = await POST(post('{"n":2}'), { params: Promise.resolve({ id: "r1" }) });
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ id: "r1", n: 2, by: "u1", params: { id: "r1" } });
  });

  it("reads the query of a GET, and answers 204 when there is nothing to say", async () => {
    const seen: unknown[] = [];
    const GET = route({ input: z.object({ q: z.string() }), requireActor: false, handle: async (input) => void seen.push(input) });
    expect((await GET(new Request("http://x/api/r?q=a%20b"))).status).toBe(204);
    expect(seen).toEqual([{ q: "a b" }]);
  });

  it("refuses strangers before the use case runs, unless they are welcome", async () => {
    const handle = vi.fn<() => Promise<string>>(async () => "ok");
    expect((await route({ actor, handle })(post("{}", {}))).status).toBe(401);
    expect(handle).not.toHaveBeenCalled();
    expect((await route({ actor, handle, requireActor: false })(post("{}", {}))).status).toBe(200);
  });

  it("answers wrong input with 400 and what is wrong", async () => {
    const POST = route({ input: z.object({ n: z.number() }), actor, handle: async () => "ok" });
    expect(await (await POST(post("{broken"))).json()).toMatchObject({ error: "invalid_json" });
    const wrong = await POST(post('{"n":"1"}'));
    expect(wrong.status).toBe(400);
    expect(await wrong.json()).toMatchObject({ error: "invalid_input", issues: [{ path: ["n"] }] });
  });
});

describe("toResponse", () => {
  it("turns each error of the domain into its status", async () => {
    const answer = async (e: unknown) => {
      const r = toResponse(e);
      return [r.status, ((await r.json()) as { error: string }).error];
    };
    expect(await answer(new NotFoundError("x"))).toEqual([404, "not_found"]);
    expect(await answer(new ForbiddenError("x"))).toEqual([403, "forbidden"]);
    expect(await answer(new ConcurrencyError("x", 0, 1))).toEqual([409, "conflict"]);
    expect(await answer(new RuleError("limit", "Three at a time."))).toEqual([422, "limit"]);
  });

  it("keeps an unexpected error to itself and logs it", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const response = toResponse(new Error("password=1234"));
    expect(response.status).toBe(500);
    expect(await response.text()).not.toContain("1234");
    expect(log).toHaveBeenCalledOnce();
  });

  it("speaks the language of the request, else English", async () => {
    const message = async (language?: string) =>
      ((await (await route({ actor, handle: async () => 1 })(post("{}", language ? { "accept-language": language } : {}))).json()) as { message: string }).message;
    expect(await message()).toBe("Please sign in.");
    expect(await message("de-DE,de;q=0.9")).toBe("Bitte anmelden.");
  });
});
