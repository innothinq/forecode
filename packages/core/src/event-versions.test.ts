import { describe, expect, it } from "vitest";
import { execute, load, Projector, versionedLog, type Model } from "./index.ts";
import { MemoryEventLog, MemoryStore } from "@forecode/memory";

const stream = { type: "reading", id: "r1" };
const versions = {
  "reading.created": {
    2: (p: { name: string }) => ({ title: p.name }),
    3: (p: { title: string }, e: { at: string }) => ({ ...p, year: Number(e.at.slice(0, 4)) }),
  },
};
type Created = { type: "reading.created"; payload: { title: string; year: number } };
const model: Model<{ title?: string; year?: number }, Created> = { stream: "reading", initial: {}, evolve: (s, e) => (e.type === "reading.created" ? e.payload : s) };

describe("versionedLog", () => {
  it("gives aggregates and projections the newest form, and leaves what is stored as it was", async () => {
    const raw = new MemoryEventLog();
    await raw.append(stream, [{ type: "reading.created", payload: { name: "Old" } }, { type: "reading.read", payload: { page: 1 } }], { expectedVersion: 0 });
    const log = versionedLog(raw, versions);
    const year = new Date().getUTCFullYear();
    expect((await load(log, model, "r1")).state).toEqual({ title: "Old", year });
    const seen: unknown[] = [];
    await new Projector(log, new MemoryStore(), [{ name: "p", handlers: { "reading.created": async (e) => void seen.push([e.schemaVersion, e.payload]) } }]).catchUp();
    expect(seen).toEqual([[3, { title: "Old", year }]]);
    expect((await log.readBack({ type: "reading.created" }))[0]!.payload).toEqual({ title: "Old", year });
    expect((await raw.readAll())[0]).toMatchObject({ schemaVersion: 1, payload: { name: "Old" } });
  });

  it("starts from the version an event has, and appends the newest", async () => {
    const raw = new MemoryEventLog();
    await raw.append(stream, [{ type: "reading.created", payload: { title: "Second" }, schemaVersion: 2 }], { expectedVersion: 0 });
    const log = versionedLog(raw, versions);
    expect((await log.readStream(stream))[0]!.payload).toMatchObject({ title: "Second" });
    await execute(log, model, "r2", () => [{ type: "reading.created", payload: { title: "New", year: 1 } }], { mustExist: false });
    expect((await raw.readStream({ type: "reading", id: "r2" }))[0]).toMatchObject({ schemaVersion: 3, payload: { title: "New", year: 1 } });
    await expect(log.append(stream, [{ type: "reading.created", payload: {}, schemaVersion: 1 }], { expectedVersion: 1 })).rejects.toThrow(/not the newest/);
  });

  it("refuses an event newer than the service, and versions with a gap", async () => {
    const raw = new MemoryEventLog();
    await raw.append(stream, [{ type: "reading.created", payload: {}, schemaVersion: 4 }], { expectedVersion: 0 });
    await expect(versionedLog(raw, versions).readAll()).rejects.toThrow(/has version 4; this service knows up to 3/);
    await expect(versionedLog(raw, {}).readStream(stream)).rejects.toThrow(/knows up to 1/);
    expect(() => versionedLog(raw, { a: { 3: (p) => p } })).toThrow(/in order/);
  });
});
