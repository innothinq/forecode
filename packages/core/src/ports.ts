import type { Store } from "./collection.ts";
import type { Actor, EventLog } from "./event-log.ts";

/** Integration events between services (NATS JetStream in the cluster). */
export interface EventBus {
  /** With an `id`, publishing the same event again (after a crash) reaches the subscribers once. */
  publish(subject: string, message: unknown, options?: { id?: string }): Promise<void>;
  /**
   * A durable consumer: it resumes where it stopped. A handler that fails gets the message again, so it
   * must bear seeing one twice.
   */
  subscribe(consumer: string, subject: string, handle: (message: unknown) => Promise<void>): Promise<() => Promise<void>>;
}

export interface ObjectStorage {
  put(key: string, body: Uint8Array, options?: { contentType?: string }): Promise<void>;
  get(key: string): Promise<Uint8Array | undefined>;
  delete(key: string): Promise<void>;
  list(prefix: string): Promise<string[]>;
}

/** A key is a path below the store: no empty part, no `.` or `..`, so it means the same in a folder and in S3. */
export function checkStorageKey(key: string): string {
  if (key.split("/").some((p) => p === "" || p === "." || p === "..")) throw new Error(`invalid storage key "${key}"`);
  return key;
}

export interface Mail {
  /** `from` defaults to the adapter's sender. */
  send(message: { from?: string; to: string[]; subject: string; text: string; html?: string }): Promise<void>;
}

/**
 * Secrets by name (`signing-key`, `mail-url`): lower case letters, digits and `-`. In the cluster
 * they come from the service's Kubernetes secrets as environment variables (`SIGNING_KEY`), locally
 * from files; a service never reads them from anywhere else.
 */
export interface Secrets {
  get(name: string): Promise<string | undefined>;
}

export async function requireSecret(secrets: Secrets, name: string): Promise<string> {
  const value = await secrets.get(name);
  if (value === undefined) throw new Error(`secret "${name}" is not set`);
  return value;
}

export function checkSecretName(name: string): string {
  if (!/^[a-z][a-z0-9-]*$/.test(name)) throw new Error(`secret name "${name}": lower case letters, digits and -`);
  return name;
}

/** Secrets from the environment: `signing-key` is `SIGNING_KEY`. */
export function envSecrets(env: Record<string, string | undefined> = process.env): Secrets {
  return { get: async (name) => env[checkSecretName(name).toUpperCase().replace(/-/g, "_")] };
}

/** Who calls, with what they may do in this app. */
export interface Caller extends Actor {
  email?: string;
  /** Roles in this app, as the identity gives them. */
  roles: string[];
  /** For a personal token: what it was made for (`atlas:translate`); empty for a signed-in person. */
  scopes: string[];
}

/** Finds the caller of a request: a signed-in person, or an AI with a personal token. */
export interface Authenticator {
  authenticate(request: Request): Promise<Caller | undefined>;
}

export interface Clock {
  now(): Date;
}

export interface Ids {
  next(): string;
}

/**
 * Everything a service may use from outside its domain. A service takes the ports it needs; an adapter
 * (`memory`, `local`, `kubernetes`, later `aws`) provides all of them with the technology of its target.
 */
export interface Ports {
  store: Store;
  log: EventLog;
  bus: EventBus;
  storage: ObjectStorage;
  mail: Mail;
  secrets: Secrets;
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

/** What an adapter package exports, so the runtime can load it by its name. */
export interface Adapter {
  createPorts(options?: { dataDir?: string | false }): Promise<Ports>;
}
