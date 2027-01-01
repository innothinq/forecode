import {
  ConcurrencyError,
  actorOf,
  checkItem,
  checkSecretName,
  checkStorageKey,
  compareRows,
  decodeCursor,
  encodeCursor,
  inRange,
  keyOf,
  planFind,
  randomIds,
  streamName,
  systemClock,
  type AppendOptions,
  type Clock,
  type Collection,
  type CollectionDef,
  type EventBus,
  type EventLog,
  type FindOptions,
  type Mail,
  type NewEvent,
  type ObjectStorage,
  type Page,
  type Ports,
  type Scalar,
  type Secrets,
  type Store,
  type StoredEvent,
  type StreamRef,
  type Versioned,
  type WriteOptions,
} from "@forecode/core";

/* ---------- Store ---------- */

interface Row {
  value: unknown;
  version: number;
}

export class MemoryStore implements Store {
  private readonly tables = new Map<string, Map<string, Row>>();

  collection<T>(def: CollectionDef<T>): Collection<T> {
    let table = this.tables.get(def.name);
    if (!table) this.tables.set(def.name, (table = new Map()));
    return new MemoryCollection(def as CollectionDef<unknown>, table) as Collection<T>;
  }
}

class MemoryCollection implements Collection<unknown> {
  constructor(
    private readonly def: CollectionDef<unknown>,
    private readonly table: Map<string, Row>,
  ) {}

  private id = (key: unknown) => JSON.stringify(keyOf(this.def, key));

  async get(key: unknown): Promise<Versioned<unknown> | undefined> {
    const row = this.table.get(this.id(key));
    return row && { value: structuredClone(row.value), version: row.version };
  }

  async put(item: unknown, options: WriteOptions = {}): Promise<number> {
    checkItem(this.def, item);
    const current = this.table.get(this.id(item))?.version ?? 0;
    check(this.def.name, options, current);
    this.table.set(this.id(item), { value: structuredClone(item), version: current + 1 });
    return current + 1;
  }

  async delete(key: unknown, options: WriteOptions = {}): Promise<void> {
    const current = this.table.get(this.id(key))?.version ?? 0;
    check(this.def.name, options, current);
    this.table.delete(this.id(key));
  }

  async find(where: unknown, options: FindOptions = {}): Promise<Page<unknown>> {
    const plan = planFind(this.def, where, options.range);
    const desc = options.order === "desc";
    const at = (value: unknown) => plan.position.map((f) => (value as Record<string, Scalar>)[f]!);
    let rows = [...this.table.values()]
      .filter(({ value }) => {
        const v = value as Record<string, Scalar | undefined>;
        if (v[plan.field] !== plan.value) return false;
        if (!plan.order) return true;
        const o = v[plan.order];
        return o !== undefined && o !== null && inRange(o, options.range);
      })
      .map((row) => ({ row, at: at(row.value) }))
      .sort((a, b) => compareRows(a.at, b.at) * (desc ? -1 : 1));
    if (options.after) {
      const after = decodeCursor(options.after, plan.position.length);
      rows = rows.filter((r) => compareRows(r.at, after) * (desc ? -1 : 1) > 0);
    }
    const limit = options.limit ?? 100;
    const page = rows.slice(0, limit);
    return {
      items: page.map((r) => ({ value: structuredClone(r.row.value), version: r.row.version })),
      next: rows.length > limit ? encodeCursor(page[page.length - 1]!.at) : undefined,
    };
  }

  async scan(options: { limit?: number; after?: string } = {}): Promise<Page<unknown>> {
    let rows = [...this.table.values()].map((row) => ({ row, at: keyOf(this.def, row.value) })).sort((a, b) => compareRows(a.at, b.at));
    if (options.after) {
      const after = decodeCursor(options.after, this.def.key.length);
      rows = rows.filter((r) => compareRows(r.at, after) > 0);
    }
    const limit = options.limit ?? 100;
    const page = rows.slice(0, limit);
    return {
      items: page.map((r) => ({ value: structuredClone(r.row.value), version: r.row.version })),
      next: rows.length > limit ? encodeCursor(page[page.length - 1]!.at) : undefined,
    };
  }

  async count(): Promise<number> {
    return this.table.size;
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
        actor: options.actor && actorOf(options.actor),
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

  async readBack(options: { before?: number; limit?: number; type?: string; stream?: StreamRef } = {}): Promise<StoredEvent[]> {
    const before = options.before ?? Number.MAX_SAFE_INTEGER;
    const matching = this.events.filter(
      (e) => e.position < before && (!options.type || e.type === options.type) && (!options.stream || streamName(e.stream) === streamName(options.stream)),
    );
    return structuredClone(matching.reverse().slice(0, options.limit ?? 50));
  }
}

/* ---------- Bus, storage, mail ---------- */

export class MemoryBus implements EventBus {
  private readonly messages: { subject: string; message: unknown }[] = [];
  private readonly consumers = new Map<string, { subject: string; handle: (m: unknown) => Promise<void>; at: number }>();

  private readonly ids = new Set<string>();

  async publish(subject: string, message: unknown, options: { id?: string } = {}): Promise<void> {
    if (options.id !== undefined) {
      if (this.ids.has(options.id)) return;
      this.ids.add(options.id);
    }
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
    this.objects.set(checkStorageKey(key), body.slice());
  }
  async get(key: string) {
    return this.objects.get(checkStorageKey(key))?.slice();
  }
  async delete(key: string) {
    this.objects.delete(checkStorageKey(key));
  }
  async list(prefix: string) {
    return [...this.objects.keys()].filter((k) => k.startsWith(prefix)).sort();
  }
}

/** Keeps sent mail for tests and the local run. */
export class MemoryMail implements Mail {
  readonly sent: Parameters<Mail["send"]>[0][] = [];
  async send(message: Parameters<Mail["send"]>[0]) {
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
