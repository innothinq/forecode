import type { Store } from "./collection";
import type { EventLog } from "./event-log";

/** Integration events between services (NATS JetStream in the cluster). */
export interface EventBus {
  publish(subject: string, message: unknown): Promise<void>;
  /** A durable consumer: it resumes where it stopped. */
  subscribe(consumer: string, subject: string, handle: (message: unknown) => Promise<void>): Promise<() => Promise<void>>;
}

export interface ObjectStorage {
  put(key: string, body: Uint8Array, options?: { contentType?: string }): Promise<void>;
  get(key: string): Promise<Uint8Array | undefined>;
  delete(key: string): Promise<void>;
  list(prefix: string): Promise<string[]>;
}

export interface Mail {
  send(message: { to: string[]; subject: string; text: string; html?: string }): Promise<void>;
}

export interface Clock {
  now(): Date;
}

export interface Ids {
  next(): string;
}

/** Everything a service may use from outside its domain. A service takes the ports it needs. */
export interface Ports {
  store: Store;
  log: EventLog;
  bus: EventBus;
  storage: ObjectStorage;
  mail: Mail;
  clock: Clock;
  ids: Ids;
  /** Releases connections. */
  close(): Promise<void>;
}

export const systemClock: Clock = { now: () => new Date() };

const ALPHABET = "0123456789abcdefghjkmnpqrstvwxyz";

/** Crockford base32 IDs: time-ordered prefix and random suffix, 16 characters. */
export const randomIds: Ids = {
  next() {
    let time = Date.now();
    let head = "";
    for (let i = 0; i < 9; i++) {
      head = ALPHABET[time % 32] + head;
      time = Math.floor(time / 32);
    }
    const bytes = crypto.getRandomValues(new Uint8Array(7));
    return head + Array.from(bytes, (b) => ALPHABET[b % 32]).join("");
  },
};
