import {
  ConcurrencyError,
  checkSecretName,
  compareCursor,
  decodeCursor,
  encodeCursor,
  matchesSort,
  randomIds,
  sortKey,
  streamName,
  systemClock,
  type AppendOptions,
  type Clock,
  type Collection,
  type CollectionDef,
  type Cursor,
  type EventBus,
  type EventLog,
  type Key,
  type Mail,
  type NewEvent,
  type ObjectStorage,
  type Page,
  type Ports,
  type Query,
  type Secrets,
  type Store,
  type StoredEvent,
  type StreamRef,
  type Versioned,
  type WriteOptions,
} from "@forecode/core";

/* ---------- Store ---------- */

interface Row {
  key: Required<Key>;
  value: unknown;
  version: number;
  indexes: Record<string, Required<Key>>;
}

const id = (key: Key) => `${key.pk}\u0000${sortKey(key)}`;
const full = (key: Key): Required<Key> => ({ pk: key.pk, sk: sortKey(key) });

export class MemoryStore implements Store {
  private readonly tables = new Map<string, Map<string, Row>>();

  collection<T>(def: CollectionDef<T>): Collection<T> {
    let table = this.tables.get(def.name);
    if (!table) this.tables.set(def.name, (table = new Map()));
    return new MemoryCollection(def, table);
  }
}

class MemoryCollection<T> implements Collection<T> {
  constructor(
    private readonly def: CollectionDef<T>,
    private readonly table: Map<string, Row>,
  ) {}

  async get(key: Key): Promise<Versioned<T> | undefined> {
    const row = this.table.get(id(key));
    return row && { value: structuredClone(row.value) as T, version: row.version };
  }

  async put(item: T, options: WriteOptions = {}): Promise<number> {
    const key = full(this.def.key(item));
    const current = this.table.get(id(key))?.version ?? 0;
    check(this.def.name, options, current);
    const indexes: Record<string, Required<Key>> = {};
    for (const [name, fn] of Object.entries(this.def.indexes)) {
      const k = fn(item);
      if (k) indexes[name] = full(k);
    }
    this.table.set(id(key), { key, value: structuredClone(item), version: current + 1, indexes });
    return current + 1;
  }

  async delete(key: Key, options: WriteOptions = {}): Promise<void> {
    const current = this.table.get(id(key))?.version ?? 0;
    check(this.def.name, options, current);
    this.table.delete(id(key));
  }

  async query(query: Query): Promise<Page<T>> {
    if (query.index && !(query.index in this.def.indexes)) throw new Error(`${this.def.name}: no index ${query.index}`);
    const position = (row: Row): Cursor | undefined => {
      const k = query.index ? row.indexes[query.index] : row.key;
      if (!k || k.pk !== query.pk || !matchesSort(k.sk, query.sk)) return undefined;
      return [k.sk, row.key.pk, row.key.sk];
    };
    const desc = query.order === "desc";
    let rows = [...this.table.values()]
      .map((row) => ({ row, at: position(row) }))
      .filter((r): r is { row: Row; at: Cursor } => r.at !== undefined)
      .sort((a, b) => compareCursor(a.at, b.at) * (desc ? -1 : 1));
    if (query.after) {
      const after = decodeCursor(query.after);
      rows = rows.filter((r) => compareCursor(r.at, after) * (desc ? -1 : 1) > 0);
    }
    const limit = query.limit ?? 100;
    const page = rows.slice(0, limit);
    return {
      items: page.map((r) => ({ value: structuredClone(r.row.value) as T, version: r.row.version })),
      next: rows.length > limit ? encodeCursor(page[page.length - 1]!.at) : undefined,
    };
  }
}

function check(target: string, options: WriteOptions, current: number) {
  if (options.expectedVersion !== undefined && options.expectedVersion !== current) {
    throw new ConcurrencyError(target, options.expectedVersion, current);
  }
}

/* ---------- Event log ---------- */

export class MemoryEventLog implements EventLog {
  private readonly events: StoredEvent[] = [];

  constructor(private readonly clock: Clock = systemClock) {}

  async append(stream: StreamRef, events: NewEvent[], options: AppendOptions): Promise<StoredEvent[]> {
    const current = this.events.filter((e) => streamName(e.stream) === streamName(stream)).length;
    if (current !== options.expectedVersion) throw new ConcurrencyError(streamName(stream), options.expectedVersion, current);
    const at = this.clock.now().toISOString();
    const stored = events.map(
      (event, i): StoredEvent => ({
        position: this.events.length + i + 1,
        stream: { ...stream },
        version: current + i + 1,
        type: event.type,
        schemaVersion: event.schemaVersion ?? 1,
        payload: structuredClone(event.payload),
        actor: options.actor && { ...options.actor },
        correlationId: options.correlationId,
        at,
      }),
    );
    this.events.push(...stored);
    return structuredClone(stored);
  }

  async readStream(stream: StreamRef, options: { fromVersion?: number; toVersion?: number } = {}): Promise<StoredEvent[]> {
    return structuredClone(
      this.events.filter(
        (e) =>
          streamName(e.stream) === streamName(stream) &&
          e.version >= (options.fromVersion ?? 1) &&
          e.version <= (options.toVersion ?? Number.MAX_SAFE_INTEGER),
      ),
    );
  }

  async readAll(options: { after?: number; limit?: number } = {}): Promise<StoredEvent[]> {
    const after = options.after ?? 0;
    return structuredClone(this.events.slice(after, after + (options.limit ?? 500)));
  }
}

/* ---------- Bus, storage, mail ---------- */

export class MemoryBus implements EventBus {
  private readonly messages: { subject: string; message: unknown }[] = [];
  private readonly consumers = new Map<string, { subject: string; handle: (m: unknown) => Promise<void>; at: number }>();

  async publish(subject: string, message: unknown): Promise<void> {
    this.messages.push({ subject, message: structuredClone(message) });
    await this.deliver();
  }

  async subscribe(consumer: string, subject: string, handle: (message: unknown) => Promise<void>) {
    const at = this.consumers.get(consumer)?.at ?? 0;
    this.consumers.set(consumer, { subject, handle, at });
    await this.deliver();
    return async () => void this.consumers.delete(consumer);
  }

  private async deliver() {
    for (const c of this.consumers.values()) {
      while (c.at < this.messages.length) {
        const m = this.messages[c.at]!;
        if (matchSubject(c.subject, m.subject)) await c.handle(structuredClone(m.message));
        c.at++;
      }
    }
  }
}

/** NATS subjects: `*` one token, `>` the rest. */
export function matchSubject(pattern: string, subject: string): boolean {
  const p = pattern.split(".");
  const s = subject.split(".");
  for (let i = 0; i < p.length; i++) {
    if (p[i] === ">") return s.length > i;
    if (p[i] !== "*" && p[i] !== s[i]) return false;
  }
  return p.length === s.length;
}

export class MemoryStorage implements ObjectStorage {
  private readonly objects = new Map<string, Uint8Array>();
  async put(key: string, body: Uint8Array) {
    this.objects.set(key, body.slice());
  }
  async get(key: string) {
    return this.objects.get(key)?.slice();
  }
  async delete(key: string) {
    this.objects.delete(key);
  }
  async list(prefix: string) {
    return [...this.objects.keys()].filter((k) => k.startsWith(prefix)).sort();
  }
}

/** Keeps sent mail for tests and the local run. */
export class MemoryMail implements Mail {
  readonly sent: { to: string[]; subject: string; text: string; html?: string }[] = [];
  async send(message: { to: string[]; subject: string; text: string; html?: string }) {
    this.sent.push(structuredClone(message));
  }
}

/** Secrets a test sets. */
export class MemorySecrets implements Secrets {
  private readonly values: Map<string, string>;
  constructor(values: Record<string, string> = {}) {
    this.values = new Map(Object.entries(values));
  }
  async get(name: string) {
    return this.values.get(checkSecretName(name));
  }
}

/** A clock the test moves. */
export class FixedClock implements Clock {
  constructor(private time = new Date("2026-01-01T00:00:00Z")) {}
  now() {
    return new Date(this.time);
  }
  advance(ms: number) {
    this.time = new Date(this.time.getTime() + ms);
  }
}

export function memoryPorts(options: { clock?: Clock } = {}): Ports {
  const clock = options.clock ?? systemClock;
  return {
    store: new MemoryStore(),
    log: new MemoryEventLog(clock),
    bus: new MemoryBus(),
    storage: new MemoryStorage(),
    mail: new MemoryMail(),
    secrets: new MemorySecrets(),
    clock,
    ids: randomIds,
    close: async () => {},
  };
}
