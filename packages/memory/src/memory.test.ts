import { Projector, relay, type StoredEvent } from "@forecode/core";
import { expect, it } from "vitest";
import { eventBusSuite, eventLogSuite, storageSuite, storeSuite } from "@forecode/conformance";
import { MemoryBus, MemoryEventLog, MemoryStorage, MemoryStore } from "./index.ts";

storeSuite("memory", async () => ({ subject: new MemoryStore() }));
eventLogSuite("memory", async () => ({ subject: new MemoryEventLog() }));
storageSuite("memory", async () => ({ subject: new MemoryStorage() }));
eventBusSuite("memory", async () => ({ subject: new MemoryBus() }));

it("the relay sends events out of the log once each, none from before it", async () => {
  const log = new MemoryEventLog();
  const store = new MemoryStore();
  const bus = new MemoryBus();
  const seen: unknown[] = [];
  await bus.subscribe("reader", "reading.>", async (m) => void seen.push(m));
  await log.append({ type: "reading", id: "r1" }, [{ type: "reading.created", payload: {} }, { type: "reading.renamed", payload: {} }], { expectedVersion: 0 });
  const make = (e: StoredEvent) => ({ subject: "reading.created", message: { id: e.stream.id } });
  const later = relay(bus, { name: "later", since: new Date(Date.now() + 60_000), events: { "reading.created": make } });
  await new Projector(log, store, [later]).catchUp();
  expect(seen).toEqual([]);
  const now = relay(bus, { since: new Date(0), events: { "reading.created": make, "reading.renamed": () => undefined } });
  await new Projector(log, store, [now]).catchUp();
  // A crash before the checkpoint was kept: everything goes out again, nobody gets it twice.
  await new Projector(log, new MemoryStore(), [now]).catchUp();
  expect(seen).toEqual([{ id: "r1" }]);
});
