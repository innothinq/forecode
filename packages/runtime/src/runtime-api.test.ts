import { describe, expect, it } from "vitest";
import { z } from "zod";
import { defineCollection, defineProjection, defineService, execute, Projector, RuleError, type Model, type StoredEvent } from "@forecode/core";
import { defineApi, fn, handler } from "@forecode/api";
import { memoryPorts } from "@forecode/memory";
import { defineReadModel, planMigration, runtime, type RuntimeKeys } from "./index.ts";

/* ---------- the platform's side: a key and its tokens, as forecode.dev signs them ---------- */

const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const part = (value: unknown) => b64(new TextEncoder().encode(JSON.stringify(value)));

async function platform(kid = "k1") {
  const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const { x } = await crypto.subtle.exportKey("jwk", pair.publicKey);
  const keys: RuntimeKeys = { keys: [{ kty: "OKP", crv: "Ed25519", x: x!, kid, alg: "EdDSA" }] };
  let n = 0;
  return {
    keys,
    async token(claims: { aud?: string; op: string; sub?: string; origin?: "person" | "ai"; exp?: number }) {
      const iat = Math.floor(Date.now() / 1000);
      const body = `${part({ alg: "EdDSA", typ: "JWT", kid })}.${part({ aud: "dep-1", sub: "ada", origin: "person", iat, exp: iat + 60, jti: `j${++n}`, ...claims })}`;
      return `${body}.${b64(new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, pair.privateKey, new TextEncoder().encode(body))))}`;
    },
  };
}

/* ---------- a small service: notes, with a read model in two versions ---------- */

type Note = { text: string; owner: string };
type NoteEvent = { type: "note.written"; payload: Note };
const noteModel: Model<Note | undefined, NoteEvent> = { stream: "note", initial: undefined, evolve: (_, e) => e.payload };

interface NoteView {
  id: string;
  text: string;
  owner: string;
  /** Version 2 adds how long a note is. */
  length?: number;
}
const noteViews = defineCollection<NoteView>({ name: "note_view", key: "id" });
const project = (withLength: boolean) =>
  defineProjection({
    name: "note_view",
    handlers: {
      "note.written": async (event: StoredEvent, store) => {
        const { text, owner } = event.payload as Note;
        await store.collection(noteViews).put({ id: event.stream.id, text, owner, ...(withLength ? { length: text.length } : {}) });
      },
    },
  });

function notes(options: { snapshot: boolean }) {
  const ports = memoryPorts();
  const readModel = defineReadModel({
    name: "note_view",
    collection: noteViews,
    versions: [
      { version: 1, projection: project(false) },
      {
        version: 2,
        projection: project(true),
        ...(options.snapshot ? { up: (n: NoteView) => ({ ...n, length: n.text.length }), down: ({ length: _, ...n }: NoteView) => n } : {}),
      },
    ],
  });
  const projector = new Projector(ports.log, ports.store, [readModel.projection]);
  const api = defineApi({
    notes: {
      write: fn({
        description: "Writes a note.",
        input: z.object({ text: z.string().min(1), tag: z.string().optional(), due: z.string().nullable().optional() }),
        handle: async ({ text }, { actor }) => {
          if (text === "nope") throw new RuleError("note.text", "Not this text.");
          if (text === "boom") throw new Error("disk full");
          const id = ports.ids.next();
          await execute(ports.log, noteModel, id, (): NoteEvent[] => [{ type: "note.written", payload: { text, owner: actor!.id } }], { actor: actor!, mustExist: false });
          await projector.catchUp();
          return { id };
        },
      }),
      via: fn({
        description: "Says whether the platform called.",
        input: z.object({}),
        handle: async (_, { platform }) => ({ platform: platform === true }),
      }),
    },
  });
  const service = defineService({ name: "notes", routes: ["notes.example.com"], uses: { database: true }, events: { publishes: ["notes.note.written"] } });
  return { ports, api, readModel, projector, service };
}

async function setup(options: { snapshot?: boolean; deployment?: string } = {}) {
  const p = await platform();
  const app = notes({ snapshot: options.snapshot ?? true });
  const rt = runtime({
    service: app.service,
    api: app.api,
    ports: app.ports,
    readModels: [app.readModel],
    sources: { notes: "src/application/notes.ts" },
    roles: { writer: ["notes.write"] },
    frontend: { routes: ["/"], project: "Notes app" },
    revision: "abc1234",
    deployment: options.deployment ?? "dep-1",
    platform: "https://forecode.dev",
    keys: async () => p.keys,
  });
  const call = async (op: string, input: unknown = {}, claims: Parameters<typeof p.token>[0] = { op }) =>
    rt.handle(
      new Request(`https://notes.example.com/_forecode/runtime/${op}`, {
        method: "POST",
        headers: { authorization: `Bearer ${await p.token(claims)}` },
        body: JSON.stringify(input),
      }),
    );
  const answer = async (op: string, input: unknown = {}) => {
    const response = await call(op, input);
    expect(response.status).toBe(200);
    return response.json();
  };
  return { ...app, p, rt, call, answer };
}

describe("runtime API: tokens", () => {
  it("answers only a token of the platform for this deployment and this operation, once", async () => {
    const { p, rt, call } = await setup();
    expect((await call("describe")).status).toBe(200);
    expect((await call("describe", {}, { op: "describe", aud: "dep-2" })).status).toBe(401);
    expect((await call("describe", {}, { op: "logs" })).status).toBe(401);
    expect((await call("describe", {}, { op: "describe", exp: 1 })).status).toBe(401);

    const token = await p.token({ op: "describe" });
    const request = () => new Request("https://n/_forecode/runtime/describe", { method: "POST", headers: { authorization: `Bearer ${token}` } });
    expect((await rt.handle(request())).status).toBe(200);
    expect((await rt.handle(request())).status).toBe(401);

    const other = await platform();
    const forged = await other.token({ op: "describe" });
    expect((await rt.handle(new Request("https://n/_forecode/runtime/describe", { method: "POST", headers: { authorization: `Bearer ${forged}` } }))).status).toBe(401);
    expect((await rt.handle(new Request("https://n/_forecode/runtime/describe", { method: "POST" }))).status).toBe(401);
    expect((await rt.handle(new Request("https://n/_forecode/runtime/describe"))).status).toBe(405);
    expect((await rt.handle(new Request("https://n/_forecode/runtime/drop", { method: "POST" }))).status).toBe(404);
  });

  it("is off until it knows its deployment and its platform", async () => {
    const app = notes({ snapshot: true });
    const off = runtime({ service: app.service, api: app.api, ports: app.ports, deployment: "", platform: "" });
    expect((await off.handle(new Request("https://n/_forecode/runtime/describe", { method: "POST" }))).status).toBe(404);
  });

  it("fetches the platform's keys again when a token names a new one (a rotated key)", async () => {
    const first = await platform("k1");
    const second = await platform("k2");
    let current = first.keys;
    let fetched = 0;
    const app = notes({ snapshot: true });
    const rt = runtime({ service: app.service, api: app.api, ports: app.ports, deployment: "dep-1", platform: "https://p", keys: async () => (fetched++, current) });
    const send = async (token: string) =>
      (await rt.handle(new Request("https://n/_forecode/runtime/logs", { method: "POST", headers: { authorization: `Bearer ${token}` } }))).status;
    expect(await send(await first.token({ op: "logs" }))).toBe(200);
    current = second.keys;
    expect(await send(await first.token({ op: "logs" }))).toBe(200);
    expect(fetched).toBe(1);
    // Within the refetch interval an unknown key does not hit the platform again; the first one fetches.
    expect(await send(await second.token({ op: "logs" }))).toBe(401);
    expect(fetched).toBe(1);
  });
});

describe("runtime API: operations", () => {
  it("describes the service: functions, read models, events with counts, roles, frontend and metrics", async () => {
    const { answer, rt, api } = await setup();
    await answer("invoke", { function: "notes.write", input: { text: "first" } });
    const observed = handler(api, { actor: async () => ({ id: "bo", origin: "person" }), observe: rt.observe });
    await observed(new Request("https://n/api/notes/write", { method: "POST", body: JSON.stringify({ text: "boom" }) }));
    const description = await answer("describe");
    expect(description).toMatchObject({
      service: "notes",
      revision: "abc1234",
      functions: [
        {
          name: "notes.write",
          description: "Writes a note.",
          source: "src/application/notes.ts",
          input: [
            { name: "text", type: "string", optional: false },
            { name: "tag", type: "string", optional: true },
            { name: "due", type: "string | null", optional: true },
          ],
          method: "POST",
          path: "/api/notes/write",
        },
        { name: "notes.via" },
      ],
      readModels: [{ name: "note_view", version: 2, rows: 1, versions: [{ version: 1, snapshot: false }, { version: 2, snapshot: true }] }],
      events: { publishes: ["notes.note.written"], subscribes: [], counts: { "note.written": 1 } },
      roles: [{ name: "writer", grants: ["notes.write"] }],
      frontend: { revision: "abc1234", routes: ["/"], project: "Notes app" },
    });
    expect(description.operations).toEqual([{ name: "notes.write", calls: 2, errorShare: 0.5, p95ms: expect.any(Number) }]);
  });

  it("invokes a function as the person or AI the platform names; a refusal and a failure are told apart", async () => {
    const { answer, ports, call } = await setup();
    const ok = await (await call("invoke", { function: "notes.write", input: { text: "by an AI" } }, { op: "invoke", sub: "ada", origin: "ai" })).json();
    expect(ok).toMatchObject({ status: "ok", output: { id: expect.any(String) }, ms: expect.any(Number) });
    expect((await ports.log.readBack())[0]!.actor).toEqual({ id: "ada", origin: "ai" });
    // the function knows the platform called, which checked who may (an identity lets it manage)
    expect(await answer("invoke", { function: "notes.via", input: {} })).toMatchObject({ status: "ok", output: { platform: true } });

    expect(await answer("invoke", { function: "notes.write", input: { text: "nope" } })).toMatchObject({ status: "refused", output: { rule: "note.text" } });
    expect(await answer("invoke", { function: "notes.write", input: { text: "" } })).toMatchObject({ status: "refused" });
    expect(await answer("invoke", { function: "notes.write", input: { text: "boom" } })).toMatchObject({ status: "error", output: { message: "disk full" } });
    expect((await call("invoke", { function: "notes.erase", input: {} })).status).toBe(404);

    const { logs } = await answer("logs", { level: "error" });
    expect(logs).toEqual([expect.objectContaining({ level: "error", message: "notes.write by ada: disk full", operation: "notes.write" })]);
  });

  it("reads the event log newest first, page by page, by type or stream", async () => {
    const { answer } = await setup();
    const ids: string[] = [];
    for (const text of ["a", "b", "c"]) ids.push((await answer("invoke", { function: "notes.write", input: { text } })).output.id);
    const first = await answer("events", { limit: 2 });
    expect(first.events.map((e: { payload: Note }) => e.payload.text)).toEqual(["c", "b"]);
    expect(first.events[0]).toMatchObject({ stream: `note/${ids[2]}`, type: "note.written", actor: { id: "ada", origin: "person" } });
    expect((await answer("events", { after: first.next })).events.map((e: { payload: Note }) => e.payload.text)).toEqual(["a"]);
    expect((await answer("events", { stream: `note/${ids[0]}` })).events).toHaveLength(1);
    expect((await answer("events", { type: "note.deleted" })).events).toEqual([]);
  });

  it("pages through a read model's rows", async () => {
    const { answer, call } = await setup();
    for (const text of ["a", "b", "c"]) await answer("invoke", { function: "notes.write", input: { text } });
    const first = await answer("rows", { readModel: "note_view", limit: 2 });
    expect(first.rows).toHaveLength(2);
    const rest = await answer("rows", { readModel: "note_view", after: first.next });
    expect([...first.rows, ...rest.rows].map((r: NoteView) => r.text).sort()).toEqual(["a", "b", "c"]);
    expect(rest.next).toBeUndefined();
    expect((await call("rows", { readModel: "nothing" })).status).toBe(404);
  });
});

describe("runtime API: read-model migrations", () => {
  it("plans by snapshot migrations when every step has them, else a rebuild", () => {
    const { readModel } = notes({ snapshot: true });
    expect(planMigration(readModel, 2, 1)).toEqual({ from: 2, to: 1, mode: "snapshot", steps: [{ from: 2, to: 1 }] });
    expect(planMigration(notes({ snapshot: false }).readModel, 2, 1).mode).toBe("rebuild");
    expect(() => planMigration(readModel, 2, 2)).toThrow(/at version 2 already/);
    expect(() => planMigration(readModel, 2, 3)).toThrow(/no version 3/);
  });

  it("moves a read model down and up by its snapshot migrations; new events follow the active version", async () => {
    const { answer, call } = await setup({ snapshot: true });
    await answer("invoke", { function: "notes.write", input: { text: "four" } });
    expect(await answer("migrate", { readModel: "note_view", to: 1 })).toMatchObject({ readModel: "note_view", from: 2, to: 1, mode: "snapshot" });
    expect((await answer("rows", { readModel: "note_view" })).rows).toEqual([expect.not.objectContaining({ length: expect.anything() })]);
    await answer("invoke", { function: "notes.write", input: { text: "at one" } });
    expect((await answer("rows", { readModel: "note_view" })).rows.every((r: NoteView) => r.length === undefined)).toBe(true);

    expect(await answer("migrate", { readModel: "note_view", to: 2 })).toMatchObject({ from: 1, to: 2, mode: "snapshot" });
    expect((await answer("rows", { readModel: "note_view" })).rows.map((r: NoteView) => r.length).sort()).toEqual([4, 6]);
    expect((await answer("describe")).readModels[0].version).toBe(2);
    expect((await call("migrate", { readModel: "note_view", to: 2 })).status).toBe(422);
    expect((await call("migrate", { readModel: "note_view", to: 7 })).status).toBe(422);
    expect((await answer("logs")).logs[0].message).toMatch(/^note_view moved from version 1 to 2 by snapshot in \d+ ms, by ada$/);
  });

  it("rebuilds at the target from the event log when a step has no snapshot migration", async () => {
    const { answer } = await setup({ snapshot: false });
    await answer("invoke", { function: "notes.write", input: { text: "four" } });
    expect(await answer("migrate", { readModel: "note_view", to: 1 })).toMatchObject({ from: 2, to: 1, mode: "rebuild" });
    expect((await answer("rows", { readModel: "note_view" })).rows).toEqual([expect.objectContaining({ text: "four" })]);
    expect((await answer("rows", { readModel: "note_view" })).rows[0].length).toBeUndefined();
    expect(await answer("migrate", { readModel: "note_view", to: 2 })).toMatchObject({ mode: "rebuild" });
    expect((await answer("rows", { readModel: "note_view" })).rows[0].length).toBe(4);
  });

  it("refuses versions out of order and projections of another name", () => {
    expect(() => defineReadModel({ name: "x", collection: noteViews, versions: [{ version: 2, projection: { ...project(true), name: "x" } }] })).toThrow(/in order/);
    expect(() => defineReadModel({ name: "x", collection: noteViews, versions: [{ version: 1, projection: project(true) }] })).toThrow(/projects as "note_view"/);
  });
});
