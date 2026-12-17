import { describe, expect, it } from "vitest";
import { z } from "zod";
import { memoryPorts } from "@forecode/memory";
import { route } from "@forecode/next";
import { readings } from "../src/application/readings.ts";

// What `app/api/readings/route.ts` and `app/api/readings/[id]/passages/route.ts` export in Next.js.
const app = readings(memoryPorts());
const actor = async (request: Request) => {
  const user = request.headers.get("x-test-user");
  return user ? { id: user, origin: "person" as const } : undefined;
};
const POST_reading = route({
  actor,
  input: z.object({ title: z.string(), goal: z.string().default("") }),
  handle: async (input, { actor }) => ({ id: await app.create(input, actor!) }),
  status: 201,
});
const POST_passage = route({
  actor,
  input: z.object({ id: z.string(), address: z.string(), note: z.string().default("") }),
  handle: ({ id, ...passage }, { actor }) => app.addPassage(id, passage, actor!),
});

const post = (body: unknown, user?: string) =>
  new Request("http://local/api", { method: "POST", body: JSON.stringify(body), headers: user ? { "x-test-user": user } : {} });

describe("readings over HTTP", () => {
  it("creates a reading and maps the domain's refusals to status codes", async () => {
    const created = await POST_reading(post({ title: "Winter" }, "ayse"));
    expect(created.status).toBe(201);
    const { id } = (await created.json()) as { id: string };

    expect((await POST_passage(post({ address: "letters/1" }, "ayse"), { params: { id } })).status).toBe(204);
    expect((await POST_passage(post({ address: "letters/1" }, "ayse"), { params: { id } })).status).toBe(422);
    expect((await POST_passage(post({ address: "letters/2" }, "mehmet"), { params: { id } })).status).toBe(403);
    expect((await POST_passage(post({ address: "letters/2" }, "ayse"), { params: { id: "nope" } })).status).toBe(404);
    expect((await POST_passage(post({ address: "essays/25/6b#3a-h1.2" }, "ayse"), { params: { id } })).status).toBe(204);
    expect((await POST_passage(post({ address: "essays#0f3a" }, "ayse"), { params: { id } })).status).toBe(422);
    expect((await POST_reading(post({ goal: 1 }, "ayse"))).status).toBe(400);
    expect((await POST_reading(post({ title: "Winter" }))).status).toBe(401);
  });
});
