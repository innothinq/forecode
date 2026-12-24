import { jetstream, type ConsumerMessages, type JsMsg } from "@nats-io/jetstream";
import { jwtAuthenticator, wsconnect, type NatsConnection } from "@nats-io/nats-core";
import type { EventBus } from "@forecode/core";
import { matchSubject } from "@forecode/memory";

/** What `FORECODE_BUS` holds, as base64url JSON: forecode.dev makes it when a lead connects the service. */
export interface BusCredentials {
  url: string;
  /** The service's name on the bus; also its durable consumer. */
  id: string;
  /** Subjects start with it: `e.production.`. */
  prefix: string;
  stream: string;
  jwt: string;
  seed: string;
}

export interface ClosableBus extends EventBus {
  close(): Promise<void>;
}

const missing = () => Promise.reject(new Error("no event bus: connect this service to its workspace's bus on forecode.dev (FORECODE_BUS)"));
/** Without a bus nothing pretends to be published. */
export const noBus: ClosableBus = { publish: missing, subscribe: missing, close: async () => {} };

const RECONNECT_MS = 5_000;
/** How long a failed message waits after its first, second … try; the platform's consumer gives up after the last. */
const AGAIN_MS = [1_000, 10_000, 60_000, 300_000, 900_000];

/**
 * The workspace's bus: NATS JetStream over a WebSocket. The platform makes the service's one durable
 * consumer, for the events it declares; several handlers share it. A message is done when every handler
 * that wants it succeeded; otherwise it comes again, and handlers that had succeeded are not called twice
 * by this process.
 */
export function natsBus(access: string): ClosableBus {
  const c = JSON.parse(Buffer.from(access, "base64url").toString("utf8")) as BusCredentials;
  const inboxPrefix = `_INBOX_${c.id}`;
  const handlers = new Map<string, { subject: string; handle: (message: unknown) => Promise<void> }>();
  const done = new Map<number, Set<string>>();
  let connection: Promise<NatsConnection> | undefined;
  let messages: ConsumerMessages | undefined;
  let consuming = false;
  let closed = false;

  const connect = () =>
    (connection ??= wsconnect({
      servers: c.url,
      name: c.id,
      inboxPrefix,
      authenticator: jwtAuthenticator(c.jwt, new TextEncoder().encode(c.seed)),
      maxReconnectAttempts: -1,
    }).then(
      (nc) => {
        // Revoked or replaced credentials end the connection for good: the next use tries anew.
        void nc.closed().then(() => (connection = undefined));
        return nc;
      },
      (error: unknown) => {
        connection = undefined;
        throw error;
      },
    ));

  async function deliver(m: JsMsg) {
    // `e.production.corpus.released`, or replayed for this service alone: `r.<id>.e.production.corpus.released`.
    const replayed = `r.${c.id}.`;
    const full = m.subject.startsWith(replayed) ? m.subject.slice(replayed.length) : m.subject;
    const subject = full.startsWith(c.prefix) ? full.slice(c.prefix.length) : full;
    const wanted = [...handlers].filter(([, h]) => matchSubject(h.subject, subject));
    // Declared but not handled here (yet): it stays, until it counts as failed.
    const again = AGAIN_MS[Math.min(m.info.deliveryCount, AGAIN_MS.length) - 1]!;
    if (wanted.length === 0) return m.nak(again);
    const succeeded = done.get(m.seq) ?? new Set<string>();
    if (done.size > 1000) done.clear();
    done.set(m.seq, succeeded);
    const beat = setInterval(() => m.working(), 10_000);
    try {
      const message: unknown = m.json();
      for (const [name, h] of wanted) {
        if (succeeded.has(name)) continue;
        await h.handle(structuredClone(message));
        succeeded.add(name);
      }
      done.delete(m.seq);
      m.ack();
    } catch (error) {
      console.error(`event ${subject}`, error);
      m.nak(again);
    } finally {
      clearInterval(beat);
    }
  }

  async function consume() {
    if (consuming) return;
    consuming = true;
    while (!closed && handlers.size > 0) {
      try {
        const consumer = await jetstream(await connect(), { checkAPI: false }).consumers.get(c.stream, c.id);
        messages = await consumer.consume({ max_messages: 1 });
        for await (const m of messages) await deliver(m);
      } catch (error) {
        console.error("event bus", error);
      }
      if (!closed && handlers.size > 0) await new Promise((resolve) => setTimeout(resolve, RECONNECT_MS));
    }
    consuming = false;
  }

  return {
    async publish(subject, message, options = {}) {
      await jetstream(await connect(), { checkAPI: false }).publish(c.prefix + subject, JSON.stringify(message ?? null), options.id === undefined ? {} : { msgID: `${c.id}:${options.id}` });
    },
    async subscribe(consumer, subject, handle) {
      handlers.set(consumer, { subject, handle });
      void consume();
      return async () => {
        handlers.delete(consumer);
        if (handlers.size === 0) await messages?.close();
      };
    },
    async close() {
      closed = true;
      await messages?.close();
      await (await connection?.catch(() => undefined))?.close();
    },
  };
}
