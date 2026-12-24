import { jetstreamManager } from "@nats-io/jetstream";
import { wsconnect } from "@nats-io/nats-core";
import { eventBusSuite } from "@forecode/conformance";
import { describe, expect, it } from "vitest";
import { natsBus, noBus } from "./bus.ts";

it("without a bus, publishing fails instead of losing the event", async () => {
  await expect(noBus.publish("corpus.released", {})).rejects.toThrow(/no event bus/);
  await expect(noBus.subscribe("reader", "corpus.>", async () => {})).rejects.toThrow(/no event bus/);
});

/** A NATS server with JetStream and a WebSocket, without accounts: `ws://localhost:4334` (see CI). */
const url = process.env.FORECODE_TEST_NATS_URL ?? "";

describe.skipIf(!url)("on a real server", () => {
  let n = 0;
  /** What the platform prepares for a service: its consumer and credentials. */
  const connected = async (id = `t${Date.now()}x${n++}`) => {
    const nc = await wsconnect({ servers: url });
    const jsm = await jetstreamManager(nc);
    const stream = `EVENTS_${id}`;
    await jsm.streams.add({ name: stream, subjects: [`e.${id}.>`, `r.${id}.>`] });
    await jsm.consumers.add(stream, { name: id, durable_name: id, filter_subjects: [`e.${id}.corpus.>`, `r.${id}.>`], ack_policy: "explicit", max_deliver: 6 });
    const access = Buffer.from(JSON.stringify({ url, id, stream, prefix: `e.${id}.`, jwt: "none", seed: "SUAEKT5WSMYIK7IFD2YEOQZ6WECQSD3PP23HPHUL5TBX23OUCS5AARLYWU" })).toString("base64url");
    const close = async () => {
      await jsm.streams.delete(stream);
      await nc.close();
    };
    return { id, access, nc, close };
  };

  eventBusSuite("NATS", async () => {
    const { access, close } = await connected();
    const bus = natsBus(access);
    return { subject: bus, close: async () => {
      await bus.close();
      await close();
    } };
  });

  it("brings a failed message again, only to the handler that failed", async () => {
    const { access, close } = await connected();
    const bus = natsBus(access);
    let good = 0;
    let tries = 0;
    await bus.subscribe("good", "corpus.released", async () => {
      good++;
    });
    await bus.subscribe("shaky", "corpus.released", async () => {
      if (++tries === 1) throw new Error("not yet");
    });
    await bus.publish("corpus.released", { id: "c1" });
    await expect.poll(() => tries, { timeout: 8_000 }).toBe(2);
    expect(good).toBe(1);
    await bus.close();
    await close();
  });

  it("resumes where it stopped, takes a replay and survives a message that is not JSON", async () => {
    const { id, access, nc, close } = await connected();
    const first = natsBus(access);
    const seen: unknown[] = [];
    await first.subscribe("reader", "corpus.>", async (m) => void seen.push(m));
    await first.publish("corpus.released", 1);
    await expect.poll(() => seen, { timeout: 8_000 }).toEqual([1]);
    await first.publish("corpus.released", 2);
    await expect.poll(() => seen, { timeout: 8_000 }).toEqual([1, 2]);
    await first.close();
    nc.publish(`e.${id}.corpus.released`, "{broken");
    nc.publish(`r.${id}.e.${id}.corpus.released`, "3");
    await nc.flush();
    const second = natsBus(access);
    await second.subscribe("reader", "corpus.>", async (m) => void seen.push(m));
    await expect.poll(() => seen, { timeout: 8_000 }).toEqual([1, 2, 3]);
    await second.close();
    await close();
  });
});
