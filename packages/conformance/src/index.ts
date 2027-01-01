import { describe, expect, it } from "vitest";
import { ConcurrencyError, defineCollection, type EventBus, type EventLog, type FindOptions, type ObjectStorage, type Range, type Store } from "@forecode/core";

type Factory<T> = () => Promise<{ subject: T; close?: () => Promise<void> }>;

async function using<T>(factory: Factory<T>, fn: (subject: T) => Promise<void>) {
  const { subject, close } = await factory();
  try {
    await fn(subject);
  } finally {
    await close?.();
  }
}

interface Verse {
  sura: number;
  verse: number;
  text: string;
  juz?: string;
  revealedAt?: number;
}

const verses = defineCollection<Verse>({
  name: "verses",
  key: ["sura", "verse"],
  indexes: { juz: {}, text: { order: "revealedAt" } },
  types: { sura: "number", verse: "number", revealedAt: "number" },
});

const verse = (sura: number, n: number, juz?: string): Verse => ({ sura, verse: n, text: `${sura}:${n}`, juz });

/** The contract of `Store`: every adapter passes it unchanged. */
export function storeSuite(name: string, factory: Factory<Store>) {
  describe(`${name}: Store`, () => {
    it("puts and gets with versions", () =>
      using(factory, async (store) => {
        const c = store.collection(verses);
        expect(await c.get({ sura: 1, verse: 1 })).toBeUndefined();
        expect(await c.put(verse(1, 1))).toBe(1);
        expect(await c.put({ ...verse(1, 1), text: "changed" })).toBe(2);
        expect(await c.get({ sura: 1, verse: 1 })).toEqual({ value: { ...verse(1, 1), text: "changed" }, version: 2 });
      }));

    it("refuses a put with a stale or unexpected version", () =>
      using(factory, async (store) => {
        const c = store.collection(verses);
        await c.put(verse(1, 1), { expectedVersion: 0 });
        await expect(c.put(verse(1, 1), { expectedVersion: 0 })).rejects.toBeInstanceOf(ConcurrencyError);
        await c.put(verse(1, 1), { expectedVersion: 1 });
        await expect(c.put(verse(1, 1), { expectedVersion: 1 })).rejects.toBeInstanceOf(ConcurrencyError);
      }));

    it("lets only one of two concurrent first puts win", () =>
      using(factory, async (store) => {
        const c = store.collection(verses);
        const results = await Promise.allSettled([c.put(verse(9, 1), { expectedVersion: 0 }), c.put(verse(9, 1), { expectedVersion: 0 })]);
        expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
        expect((results.find((r) => r.status === "rejected") as PromiseRejectedResult).reason).toBeInstanceOf(ConcurrencyError);
      }));

    it("deletes, with an optional expected version", () =>
      using(factory, async (store) => {
        const c = store.collection(verses);
        await c.put(verse(1, 1));
        await expect(c.delete({ sura: 1, verse: 1 }, { expectedVersion: 2 })).rejects.toBeInstanceOf(ConcurrencyError);
        await c.delete({ sura: 1, verse: 1 }, { expectedVersion: 1 });
        expect(await c.get({ sura: 1, verse: 1 })).toBeUndefined();
      }));

    it("keeps collections apart", () =>
      using(factory, async (store) => {
        const other = defineCollection<Verse>({ name: "other", key: ["sura", "verse"], types: verses.types });
        await store.collection(verses).put(verse(1, 1));
        expect(await store.collection(other).get({ sura: 1, verse: 1 })).toBeUndefined();
      }));

    it("refuses an item whose fields do not have their declared types", () =>
      using(factory, async (store) => {
        const c = store.collection(verses);
        await expect(c.put({ ...verse(1, 1), verse: "1" as never })).rejects.toThrow(/declare types/);
        await expect(c.put({ text: "no key" } as never)).rejects.toThrow(/key field/);
      }));

    it("finds the items of the first key field, ordered by the second, both ways and in ranges", () =>
      using(factory, async (store) => {
        const c = store.collection(verses);
        for (const n of [3, 1, 7, 2, 5, 10]) await c.put(verse(2, n));
        await c.put(verse(3, 1));
        const ns = async (range?: Range, order?: "asc" | "desc") => (await c.find({ sura: 2 }, { range, order })).items.map((i) => i.value.verse);
        // Numbers order by value (10 after 7), not as text.
        expect(await ns()).toEqual([1, 2, 3, 5, 7, 10]);
        expect(await ns(undefined, "desc")).toEqual([10, 7, 5, 3, 2, 1]);
        expect(await ns({ between: [2, 5] })).toEqual([2, 3, 5]);
        expect(await ns({ gt: 3 })).toEqual([5, 7, 10]);
        expect(await ns({ lte: 2 })).toEqual([1, 2]);
        expect(await ns({ equals: 7 })).toEqual([7]);
      }));

    it("pages with a cursor until the end", () =>
      using(factory, async (store) => {
        const c = store.collection(verses);
        for (let n = 1; n <= 7; n++) await c.put(verse(4, n));
        for (const order of ["asc", "desc"] as const) {
          const seen: number[] = [];
          let after: string | undefined;
          do {
            const page = await c.find({ sura: 4 }, { limit: 3, after, order });
            seen.push(...page.items.map((i) => i.value.verse));
            after = page.next;
          } while (after);
          expect(seen).toEqual(order === "asc" ? [1, 2, 3, 4, 5, 6, 7] : [7, 6, 5, 4, 3, 2, 1]);
        }
      }));

    it("finds by an indexed field, which follows updates and leaves out items without it", () =>
      using(factory, async (store) => {
        const c = store.collection(verses);
        await c.put(verse(2, 1, "juz-1"));
        await c.put(verse(1, 7, "juz-1"));
        await c.put(verse(2, 142, "juz-2"));
        await c.put(verse(2, 2));
        const juz = async (j: string) => (await c.find({ juz: j })).items.map((i) => i.value.text);
        expect(await juz("juz-1")).toEqual(["1:7", "2:1"]);
        await c.put(verse(2, 1, "juz-2"));
        expect(await juz("juz-1")).toEqual(["1:7"]);
        expect(await juz("juz-2")).toEqual(["2:1", "2:142"]);
        await c.delete({ sura: 1, verse: 7 });
        expect(await juz("juz-1")).toEqual([]);
      }));

    it("orders an index by its order field, pages it, and leaves out items without the order", () =>
      using(factory, async (store) => {
        const c = store.collection(verses);
        const at = (sura: number, n: number, revealedAt?: number) => c.put({ ...verse(sura, n), text: "same", revealedAt });
        await at(1, 1, 30);
        await at(2, 1, 10);
        await at(3, 1, 20);
        await at(4, 1, 20);
        await at(5, 1);
        const suras = async (options: FindOptions) => {
          const seen: number[] = [];
          let after: string | undefined;
          do {
            const page = await c.find({ text: "same" }, { ...options, limit: 2, after });
            seen.push(...page.items.map((i) => i.value.sura));
            after = page.next;
          } while (after);
          return seen;
        };
        expect(await suras({})).toEqual([2, 3, 4, 1]);
        expect(await suras({ order: "desc" })).toEqual([1, 4, 3, 2]);
        expect(await suras({ range: { gte: 20 } })).toEqual([3, 4, 1]);
      }));

    it("scans every item in the order of the key, page by page, and counts them", () =>
      using(factory, async (store) => {
        const c = store.collection(verses);
        expect(await c.count()).toBe(0);
        for (const [sura, n] of [[2, 1], [1, 2], [1, 1], [10, 1]] as const) await c.put(verse(sura, n));
        expect(await c.count()).toBe(4);
        const keys: string[] = [];
        let after: string | undefined;
        do {
          const page = await c.scan({ limit: 3, after });
          keys.push(...page.items.map((i) => `${i.value.sura}:${i.value.verse}`));
          after = page.next;
        } while (after);
        expect(keys).toEqual(["1:1", "1:2", "2:1", "10:1"]);
        expect((await c.scan()).items[0]).toMatchObject({ value: { text: "1:1" }, version: 1 });
      }));

    it("finds only by declared fields", () =>
      using(factory, async (store) => {
        const c = store.collection(verses);
        await expect(c.find({ verse: 1 })).rejects.toThrow(/not indexed/);
        await expect(c.find({ juz: "juz-1", sura: 1 })).rejects.toThrow(/exactly one field/);
      }));
  });
}

/** The contract of `EventLog`. */
export function eventLogSuite(name: string, factory: Factory<EventLog>) {
  const reading = (id: string) => ({ type: "reading", id });
  const ev = (type: string, payload: unknown = {}) => ({ type, payload });

  describe(`${name}: EventLog`, () => {
    it("appends with gapless stream versions and global positions", () =>
      using(factory, async (log) => {
        const a = await log.append(reading("a"), [ev("created", { title: "Üç Aylar" }), ev("renamed")], { expectedVersion: 0 });
        const b = await log.append(reading("b"), [ev("created")], { expectedVersion: 0 });
        const a2 = await log.append(reading("a"), [ev("renamed")], {
          expectedVersion: 2,
          actor: { id: "u1", origin: "ai", token: "t1" },
          correlationId: "c1",
        });
        expect(a.map((e) => e.version)).toEqual([1, 2]);
        expect(a2[0]).toMatchObject({ version: 3, actor: { id: "u1", origin: "ai", token: "t1" }, correlationId: "c1", schemaVersion: 1 });
        const positions = [...a, ...b, ...a2].map((e) => e.position);
        expect(positions).toEqual([...positions].sort((x, y) => x - y));
        expect(new Set(positions).size).toBe(4);
        expect(a[0]!.payload).toEqual({ title: "Üç Aylar" });
        expect(Number.isNaN(Date.parse(a[0]!.at))).toBe(false);
      }));

    it("keeps of a caller only who acted, not their roles", () =>
      using(factory, async (log) => {
        const caller = { id: "u1", origin: "person" as const, email: "a@b.de", roles: ["admin"], scopes: [] };
        await log.append(reading("a"), [ev("created")], { expectedVersion: 0, actor: caller });
        expect((await log.readStream(reading("a")))[0]!.actor).toEqual({ id: "u1", origin: "person" });
      }));

    it("refuses an append with a stale version", () =>
      using(factory, async (log) => {
        await log.append(reading("a"), [ev("created")], { expectedVersion: 0 });
        await expect(log.append(reading("a"), [ev("created")], { expectedVersion: 0 })).rejects.toBeInstanceOf(ConcurrencyError);
        await expect(log.append(reading("a"), [ev("renamed")], { expectedVersion: 5 })).rejects.toBeInstanceOf(ConcurrencyError);
        expect(await log.readStream(reading("a"))).toHaveLength(1);
      }));

    it("lets exactly one of two concurrent appends win", () =>
      using(factory, async (log) => {
        const results = await Promise.allSettled([
          log.append(reading("a"), [ev("created")], { expectedVersion: 0 }),
          log.append(reading("a"), [ev("created")], { expectedVersion: 0 }),
        ]);
        expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
        expect(await log.readStream(reading("a"))).toHaveLength(1);
      }));

    it("reads a stream by version range and everything after a position", () =>
      using(factory, async (log) => {
        await log.append(reading("a"), [ev("e1"), ev("e2"), ev("e3")], { expectedVersion: 0 });
        await log.append(reading("b"), [ev("f1")], { expectedVersion: 0 });
        expect((await log.readStream(reading("a"), { fromVersion: 2 })).map((e) => e.type)).toEqual(["e2", "e3"]);
        expect((await log.readStream(reading("a"), { toVersion: 2 })).map((e) => e.type)).toEqual(["e1", "e2"]);
        const all = await log.readAll();
        expect(all.map((e) => e.type)).toEqual(["e1", "e2", "e3", "f1"]);
        expect((await log.readAll({ after: all[1]!.position, limit: 1 })).map((e) => e.type)).toEqual(["e3"]);
      }));

    it("reads back from the newest, page by page, by type or by stream", () =>
      using(factory, async (log) => {
        await log.append(reading("a"), [ev("created"), ev("renamed")], { expectedVersion: 0 });
        await log.append(reading("b"), [ev("created")], { expectedVersion: 0 });
        await log.append(reading("a"), [ev("renamed")], { expectedVersion: 2 });
        const label = (events: { stream: { id: string }; type: string }[]) => events.map((e) => `${e.stream.id}:${e.type}`);
        const newest = await log.readBack({ limit: 3 });
        expect(label(newest)).toEqual(["a:renamed", "b:created", "a:renamed"]);
        expect(label(await log.readBack({ before: newest[2]!.position }))).toEqual(["a:created"]);
        expect(label(await log.readBack({ type: "created" }))).toEqual(["b:created", "a:created"]);
        expect(label(await log.readBack({ stream: reading("a"), limit: 2 }))).toEqual(["a:renamed", "a:renamed"]);
        expect(await log.readBack({ type: "nothing" })).toEqual([]);
      }));
  });
}

/** The contract of `ObjectStorage`. */
export function storageSuite(name: string, factory: Factory<ObjectStorage>) {
  const bytes = (text: string) => new TextEncoder().encode(text);
  const text = (body: Uint8Array | undefined) => body && new TextDecoder().decode(body);

  describe(`${name}: ObjectStorage`, () => {
    it("puts, gets, overwrites and deletes", () =>
      using(factory, async (storage) => {
        expect(await storage.get("videos/a.json")).toBeUndefined();
        await storage.put("videos/a.json", bytes("eins"), { contentType: "application/json" });
        expect(text(await storage.get("videos/a.json"))).toBe("eins");
        await storage.put("videos/a.json", bytes("zwei"));
        expect(text(await storage.get("videos/a.json"))).toBe("zwei");
        await storage.delete("videos/a.json");
        await storage.delete("videos/a.json");
        expect(await storage.get("videos/a.json")).toBeUndefined();
      }));

    it("lists keys by prefix, sorted", () =>
      using(factory, async (storage) => {
        for (const key of ["videos/b/2.png", "videos/a.json", "videos/b/1.png", "audio/x.wav"]) await storage.put(key, bytes(key));
        expect(await storage.list("videos/")).toEqual(["videos/a.json", "videos/b/1.png", "videos/b/2.png"]);
        expect(await storage.list("videos/b/")).toEqual(["videos/b/1.png", "videos/b/2.png"]);
        expect(await storage.list("none/")).toEqual([]);
      }));

    it("takes keys with any letters, and refuses ones that are no path", () =>
      using(factory, async (storage) => {
        const key = "Üç Aylar/a b+c&d='(1)!*.txt";
        await storage.put(key, bytes("x"));
        expect(text(await storage.get(key))).toBe("x");
        expect(await storage.list("Üç")).toEqual([key]);
        for (const bad of ["", "/a", "a/", "a//b", "../a", "a/./b"]) await expect(storage.put(bad, bytes("x"))).rejects.toThrow(/invalid storage key/);
      }));

    it("keeps bytes exactly, and a returned buffer is a copy", () =>
      using(factory, async (storage) => {
        const body = new Uint8Array([0, 255, 10, 13, 128]);
        await storage.put("bin", body);
        const read = (await storage.get("bin"))!;
        expect([...read]).toEqual([0, 255, 10, 13, 128]);
        read[0] = 7;
        expect([...(await storage.get("bin"))!]).toEqual([0, 255, 10, 13, 128]);
      }));
  });
}

/** The bus: every consumer gets every message of its subject, a failed one again, a repeated one once. */
export function eventBusSuite(name: string, factory: Factory<EventBus>) {
  describe(`EventBus: ${name}`, () => {
    const within = { timeout: 8_000 };
    it("delivers to each consumer what its subject matches, once per ID", async () => {
      const { subject: bus, close } = await factory();
      const all: unknown[] = [];
      const released: unknown[] = [];
      await bus.subscribe("all", "corpus.>", async (m) => void all.push(m));
      await bus.subscribe("released", "corpus.released", async (m) => void released.push(m));
      await bus.publish("corpus.released", { id: "c1" }, { id: "1" });
      await bus.publish("corpus.released", { id: "c1" }, { id: "1" });
      await bus.publish("corpus.removed", { id: "c2" }, { id: "2" });
      await expect.poll(() => all, within).toEqual([{ id: "c1" }, { id: "c2" }]);
      expect(released).toEqual([{ id: "c1" }]);
      await close?.();
    });
  });
}
