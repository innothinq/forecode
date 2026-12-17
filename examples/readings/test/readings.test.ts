import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ConcurrencyError, ForbiddenError, RuleError, type Ports } from "@forecode/core";
import { testPorts } from "@forecode/runtime";
import { readings } from "../src/application/readings.ts";

// The same tests run in memory (`pnpm test`) and on PostgreSQL (`pnpm test:postgres`).
const teacher = { id: "ayse", origin: "person" as const };
const assistant = { id: "ayse", origin: "ai" as const, token: "tok_1" };
const other = { id: "mehmet", origin: "person" as const };

describe("readings", () => {
  let ports: Ports;
  let app: ReturnType<typeof readings>;
  beforeEach(async () => {
    ports = await testPorts();
    app = readings(ports);
  });
  afterEach(() => ports.close());

  it("prepares a reading: passages added, ordered and listed for its owner", async () => {
    const id = await app.create({ title: "Üç Aylar, Winter reading", goal: "Yazı ve hizmetin kıymeti" }, teacher);
    await app.addPassage(id, { address: "essays/21@2026.12.1#4", note: "Main letter" }, teacher);
    await app.addPassage(id, { address: "notes/part-three/277", note: "Gönderen mektup" }, assistant);
    await app.movePassage(id, "notes/part-three/277", 0, teacher);

    const view = await app.get(id);
    expect(view.passages.map((p) => p.address)).toEqual(["notes/part-three/277", "essays/21@2026.12.1#4"]);
    expect((await app.mine(teacher)).map((r) => r.id)).toEqual([id]);
    expect(await app.mine(other)).toEqual([]);
  });

  it("keeps every version with who changed it, person or AI", async () => {
    const id = await app.create({ title: "Gaye", goal: "Vizyon" }, teacher);
    await app.addPassage(id, { address: "letters/1", note: "" }, assistant);
    await app.rename(id, "Gaye, İlim, Teknoloji", teacher);
    const history = await app.history(id);
    expect(history.map((h) => [h.version, h.type, h.actor?.origin])).toEqual([
      [1, "reading.created", "person"],
      [2, "passage.added", "ai"],
      [3, "reading.renamed", "person"],
    ]);
    expect(history[1]!.state?.title).toBe("Gaye");
  });

  it("refuses what the rules forbid", async () => {
    const id = await app.create({ title: "Winter", goal: "" }, teacher);
    await expect(app.addPassage(id, { address: "not an address", note: "" }, teacher)).rejects.toBeInstanceOf(RuleError);
    await app.addPassage(id, { address: "sualar/5", note: "" }, teacher);
    await expect(app.addPassage(id, { address: "sualar/5", note: "" }, teacher)).rejects.toBeInstanceOf(RuleError);
    await expect(app.rename(id, "Fremd", other)).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("rebuilds the read model from the log", async () => {
    const id = await app.create({ title: "Winter", goal: "" }, teacher);
    await app.addPassage(id, { address: "kastamonu_lahikasi/134", note: "" }, teacher);
    const before = await app.get(id);
    await app.rebuild();
    expect(await app.get(id)).toEqual(before);
  });

  it("lets only one of two concurrent changes from the same version win", async () => {
    const id = await app.create({ title: "Winter", goal: "" }, teacher);
    const [a, b] = await Promise.allSettled([
      ports.log.append({ type: "reading", id }, [{ type: "reading.renamed", payload: { title: "A" } }], { expectedVersion: 1 }),
      ports.log.append({ type: "reading", id }, [{ type: "reading.renamed", payload: { title: "B" } }], { expectedVersion: 1 }),
    ]);
    expect([a.status, b.status].sort()).toEqual(["fulfilled", "rejected"]);
    const rejected = [a, b].find((r) => r.status === "rejected") as PromiseRejectedResult;
    expect(rejected.reason).toBeInstanceOf(ConcurrencyError);
  });
});
