import {
  ConcurrencyError,
  actorOf,
  checkItem,
  columnName,
  columnsOf,
  decodeCursor,
  encodeCursor,
  keyOf,
  planFind,
  streamName,
  type AppendOptions,
  type Collection,
  type CollectionDef,
  type Column,
  type EventLog,
  type FieldType,
  type FindOptions,
  type NewEvent,
  type Page,
  type Range,
  type Scalar,
  type Store,
  type StoredEvent,
  type StreamRef,
  type Versioned,
  type WriteOptions,
} from "@forecode/core";

/** The database of the Kubernetes target: PostgreSQL (CloudNativePG); locally the same SQL on PGlite. */

/**
 * The few things the adapter needs from a PostgreSQL driver. JSON goes in as text (`$1::text::jsonb`):
 * postgres.js would encode a string sent as jsonb a second time.
 */
export interface SqlClient {
  query<R = Record<string, unknown>>(text: string, params?: unknown[]): Promise<R[]>;
  transaction<T>(fn: (tx: SqlClient) => Promise<T>): Promise<T>;
}

interface PgliteLike {
  query<R>(text: string, params?: unknown[]): Promise<{ rows: R[] }>;
  transaction<T>(fn: (tx: { query<R>(text: string, params?: unknown[]): Promise<{ rows: R[] }> }) => Promise<T>): Promise<T>;
}

/** PGlite: PostgreSQL in-process, for tests and the local run without Docker. */
export function fromPglite(db: PgliteLike): SqlClient {
  let queue: Promise<unknown> = Promise.resolve();
  const wrap = (q: { query<R>(t: string, p?: unknown[]): Promise<{ rows: R[] }> }, inTx: boolean): SqlClient => ({
    query: async <R>(text: string, params?: unknown[]) => (await q.query<R>(text, params)).rows,
    transaction: <T>(fn: (tx: SqlClient) => Promise<T>): Promise<T> => {
      if (inTx) return fn(wrap(q, true));
      // PGlite has one connection: transactions run one after the other.
      const run = queue.then(() => db.transaction((tx) => fn(wrap(tx, true))));
      queue = run.catch(() => undefined);
      return run;
    },
  });
  return wrap(db, false);
}

interface PostgresJsLike {
  unsafe(text: string, params?: unknown[]): Promise<unknown>;
  begin<T>(fn: (tx: PostgresJsLike) => Promise<T>): Promise<T>;
}

/** postgres.js (porsager/postgres), for the cluster. */
export function fromPostgresJs(sql: PostgresJsLike, inTx = false): SqlClient {
  return {
    query: async <R>(text: string, params?: unknown[]) => (await sql.unsafe(text, params as never)) as R[],
    transaction: <T>(fn: (tx: SqlClient) => Promise<T>) =>
      inTx ? fn(fromPostgresJs(sql, true)) : sql.begin((tx) => fn(fromPostgresJs(tx, true))) as Promise<T>,
  };
}

/** Creates the event log once; safe to run on every start. A collection creates its table on first use. */
export async function migrate(sql: SqlClient): Promise<void> {
  await sql.query(`
    create table if not exists fc_event (
      position bigserial primary key,
      stream_type text not null,
      stream_id text not null,
      version integer not null,
      type text not null,
      schema_version integer not null,
      payload jsonb not null,
      actor jsonb,
      correlation_id text,
      at timestamptz not null default now(),
      unique (stream_type, stream_id, version)
    )`);
  // The log by type, newest first (`readBack`).
  await sql.query(`create index if not exists fc_event_by_type on fc_event (type, position)`);
  await sql.query(`
    create or replace function fc_event_append_only() returns trigger language plpgsql as $$
    begin raise exception 'fc_event is append-only'; end $$`);
  await sql.query(`drop trigger if exists fc_event_no_change on fc_event`);
  await sql.query(`create trigger fc_event_no_change before update or delete on fc_event for each row execute function fc_event_append_only()`);
  await sql.query(`drop trigger if exists fc_event_no_truncate on fc_event`);
  await sql.query(`create trigger fc_event_no_truncate before truncate on fc_event for each statement execute function fc_event_append_only()`);
}

/* ---------- Store ---------- */

const SQL_TYPE: Record<FieldType, string> = { text: `text collate "C"`, number: "double precision", boolean: "boolean" };
const CAST: Record<FieldType, string> = { text: "text", number: "double precision", boolean: "boolean" };
const q = (name: string) => `"${name}"`;

/**
 * A table per collection, readable in SQL: a column per key, index and order field, the item as
 * `data`, its `version`. Columns and indexes are added as the declaration grows; nothing is dropped.
 */
export class PostgresStore implements Store {
  private readonly ready = new Map<string, Promise<void>>();
  constructor(private readonly sql: SqlClient) {}

  collection<T>(def: CollectionDef<T>): Collection<T> {
    const d = def as CollectionDef<unknown>;
    if (d.name === "fc_event") throw new Error(`collection name "${d.name}" is reserved`);
    let ready = this.ready.get(d.name);
    if (!ready) {
      ready = createTable(this.sql, d);
      ready.catch(() => this.ready.delete(d.name));
      this.ready.set(d.name, ready);
    }
    return new PostgresCollection(d, this.sql, ready) as Collection<T>;
  }
}

async function createTable(sql: SqlClient, def: CollectionDef<unknown>): Promise<void> {
  const columns = columnsOf(def);
  const keys = def.key as readonly string[];
  const table = q(def.name);
  await sql.transaction(async (tx) => {
    // Replicas starting together create the table once; services in other schemas do not wait.
    await tx.query(`select pg_advisory_xact_lock(hashtext(current_schema() || $1))`, [`:forecode:${def.name}`]);
    const keyColumns = columns.filter((c) => keys.includes(c.field));
    await tx.query(
      `create table if not exists ${table} (${keyColumns.map((c) => `${q(columnName(c.field))} ${SQL_TYPE[c.type]} not null`).join(", ")},
       data jsonb not null, version integer not null,
       primary key (${keyColumns.map((c) => q(columnName(c.field))).join(", ")}))`,
    );
    for (const c of columns) {
      if (!keys.includes(c.field)) await tx.query(`alter table ${table} add column if not exists ${q(columnName(c.field))} ${SQL_TYPE[c.type]}`);
    }
    for (const [field, index] of Object.entries<{ order?: string } | undefined>(def.indexes as never)) {
      const cols = [field, ...(index?.order ? [index.order] : []), ...keys.filter((k) => k !== field && k !== index?.order)];
      const present = [field, ...(index?.order ? [index.order] : [])].map((f) => `${q(columnName(f))} is not null`).join(" and ");
      await tx.query(
        `create index if not exists ${q(`${def.name}_by_${columnName(field)}`)} on ${table} (${cols.map((f) => q(columnName(f))).join(", ")}) where ${present}`,
      );
    }
  });
}

function rangeSql(column: string, type: FieldType, range: Range | undefined, params: unknown[]): string {
  if (!range) return "";
  const p = (v: Scalar) => `$${params.push(v)}::${CAST[type]}`;
  if ("equals" in range) return ` and ${column} = ${p(range.equals)}`;
  if ("beginsWith" in range) return ` and starts_with(${column}, $${params.push(range.beginsWith)}::text)`;
  if ("between" in range) return ` and ${column} between ${p(range.between[0])} and ${p(range.between[1])}`;
  if ("gt" in range) return ` and ${column} > ${p(range.gt)}`;
  if ("gte" in range) return ` and ${column} >= ${p(range.gte)}`;
  if ("lt" in range) return ` and ${column} < ${p(range.lt)}`;
  return ` and ${column} <= ${p(range.lte)}`;
}

class PostgresCollection implements Collection<unknown> {
  private readonly columns: Column[];
  private readonly types: Record<string, FieldType>;
  private readonly table: string;
  constructor(
    private readonly def: CollectionDef<unknown>,
    private readonly sql: SqlClient,
    private readonly ready: Promise<void>,
  ) {
    this.columns = columnsOf(def);
    this.types = Object.fromEntries(this.columns.map((c) => [c.field, c.type]));
    this.table = q(def.name);
  }

  /** `"sura" = $1::double precision and "verse" = $2::double precision` */
  private whereKey(key: unknown, params: unknown[]): string {
    const values = keyOf(this.def, key);
    return (this.def.key as readonly string[]).map((f, i) => `${q(columnName(f))} = $${params.push(values[i])}::${CAST[this.types[f]!]}`).join(" and ");
  }

  async get(key: unknown): Promise<Versioned<unknown> | undefined> {
    await this.ready;
    const params: unknown[] = [];
    const [row] = await this.sql.query<{ data: unknown; version: number }>(`select data, version from ${this.table} where ${this.whereKey(key, params)}`, params);
    return row && { value: row.data, version: row.version };
  }

  async put(item: unknown, options: WriteOptions = {}): Promise<number> {
    checkItem(this.def, item);
    await this.ready;
    const record = item as Record<string, unknown>;
    return this.sql.transaction(async (tx) => {
      const current = await this.lock(tx, item);
      this.check(options, current);
      const params: unknown[] = [JSON.stringify(item), current + 1];
      const values = this.columns.map((c) => `$${params.push(record[c.field] ?? null)}::${CAST[c.type]}`);
      const names = this.columns.map((c) => q(columnName(c.field)));
      if (current === 0) {
        try {
          await tx.query(`insert into ${this.table} (data, version, ${names.join(", ")}) values ($1::text::jsonb, $2::integer, ${values.join(", ")})`, params);
        } catch (error) {
          // Another writer inserted the same key since the lock found none.
          if ((error as { code?: string }).code === "23505") throw new ConcurrencyError(this.def.name, options.expectedVersion ?? 0, 1);
          throw error;
        }
      } else {
        const set = names.map((n, i) => `${n} = ${values[i]}`).join(", ");
        await tx.query(`update ${this.table} set data = $1::text::jsonb, version = $2::integer, ${set} where ${this.whereKey(item, params)}`, params);
      }
      return current + 1;
    });
  }

  async delete(key: unknown, options: WriteOptions = {}): Promise<void> {
    await this.ready;
    await this.sql.transaction(async (tx) => {
      const current = await this.lock(tx, key);
      this.check(options, current);
      const params: unknown[] = [];
      await tx.query(`delete from ${this.table} where ${this.whereKey(key, params)}`, params);
    });
  }

  async find(where: unknown, options: FindOptions = {}): Promise<Page<unknown>> {
    const plan = planFind(this.def, where, options.range);
    await this.ready;
    const desc = options.order === "desc";
    const limit = options.limit ?? 100;
    const col = (f: string) => q(columnName(f));
    const params: unknown[] = [];
    let text = `select data, version from ${this.table} where ${col(plan.field)} = $${params.push(plan.value)}::${CAST[this.types[plan.field]!]}`;
    if (plan.order) text += ` and ${col(plan.order)} is not null` + rangeSql(col(plan.order), this.types[plan.order]!, options.range, params);
    if (options.after) {
      const after = decodeCursor(options.after, plan.position.length);
      const left = plan.position.map(col).join(", ");
      const right = plan.position.map((f, i) => `$${params.push(after[i])}::${CAST[this.types[f]!]}`).join(", ");
      text += ` and (${left}) ${desc ? "<" : ">"} (${right})`;
    }
    text += ` order by ${plan.position.map((f) => `${col(f)} ${desc ? "desc" : "asc"}`).join(", ")} limit ${limit + 1}`;
    const rows = await this.sql.query<{ data: Record<string, Scalar>; version: number }>(text, params);
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    return {
      items: page.map((r) => ({ value: r.data, version: r.version })),
      next: rows.length > limit && last ? encodeCursor(plan.position.map((f) => last.data[f]!)) : undefined,
    };
  }

  async scan(options: { limit?: number; after?: string } = {}): Promise<Page<unknown>> {
    await this.ready;
    const keys = this.def.key as readonly string[];
    const limit = options.limit ?? 100;
    const col = (f: string) => q(columnName(f));
    const params: unknown[] = [];
    let text = `select data, version from ${this.table}`;
    if (options.after) {
      const after = decodeCursor(options.after, keys.length);
      text += ` where (${keys.map(col).join(", ")}) > (${keys.map((f, i) => `$${params.push(after[i])}::${CAST[this.types[f]!]}`).join(", ")})`;
    }
    text += ` order by ${keys.map(col).join(", ")} limit ${limit + 1}`;
    const rows = await this.sql.query<{ data: Record<string, Scalar>; version: number }>(text, params);
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    return {
      items: page.map((r) => ({ value: r.data, version: r.version })),
      next: rows.length > limit && last ? encodeCursor(keyOf(this.def, last.data)) : undefined,
    };
  }

  async count(): Promise<number> {
    await this.ready;
    const [row] = await this.sql.query<{ n: string | number }>(`select count(*) as n from ${this.table}`);
    return Number(row?.n ?? 0);
  }

  private async lock(tx: SqlClient, key: unknown): Promise<number> {
    const params: unknown[] = [];
    const [row] = await tx.query<{ version: number }>(`select version from ${this.table} where ${this.whereKey(key, params)} for update`, params);
    return row?.version ?? 0;
  }

  private check(options: WriteOptions, current: number) {
    if (options.expectedVersion !== undefined && options.expectedVersion !== current) {
      throw new ConcurrencyError(this.def.name, options.expectedVersion, current);
    }
  }
}

/* ---------- Event log ---------- */

interface EventRow {
  position: string | number;
  stream_type: string;
  stream_id: string;
  version: number;
  type: string;
  schema_version: number;
  payload: unknown;
  actor: StoredEvent["actor"] | null;
  correlation_id: string | null;
  at: Date | string;
}

const toEvent = (r: EventRow): StoredEvent => ({
  position: Number(r.position),
  stream: { type: r.stream_type, id: r.stream_id },
  version: r.version,
  type: r.type,
  schemaVersion: r.schema_version,
  payload: r.payload,
  actor: r.actor ?? undefined,
  correlationId: r.correlation_id ?? undefined,
  at: new Date(r.at).toISOString(),
});

export class PostgresEventLog implements EventLog {
  constructor(private readonly sql: SqlClient) {}

  async append(stream: StreamRef, events: NewEvent[], options: AppendOptions): Promise<StoredEvent[]> {
    try {
      return await this.sql.transaction(async (tx) => {
        // Appends are serialized, so positions commit in order and a reader never skips one. Per
        // schema: services sharing a database in schemas of their own (a workspace each on Citus)
        // never wait for each other. In public the key stays the one before, for rolling updates.
        await tx.query(`select pg_advisory_xact_lock(hashtext(case current_schema() when 'public' then 'fc_event' else current_schema() || '.fc_event' end))`);
        const [row] = await tx.query<{ version: number }>(
          `select coalesce(max(version), 0)::int as version from fc_event where stream_type = $1 and stream_id = $2`,
          [stream.type, stream.id],
        );
        const current = row?.version ?? 0;
        if (current !== options.expectedVersion) throw new ConcurrencyError(streamName(stream), options.expectedVersion, current);
        const stored: StoredEvent[] = [];
        for (const [i, event] of events.entries()) {
          const [inserted] = await tx.query<EventRow>(
            `insert into fc_event (stream_type, stream_id, version, type, schema_version, payload, actor, correlation_id)
             values ($1, $2, $3, $4, $5, $6::text::jsonb, $7::text::jsonb, $8) returning *`,
            [
              stream.type,
              stream.id,
              current + i + 1,
              event.type,
              event.schemaVersion ?? 1,
              JSON.stringify(event.payload),
              options.actor ? JSON.stringify(actorOf(options.actor)) : null,
              options.correlationId ?? null,
            ],
          );
          stored.push(toEvent(inserted!));
        }
        return stored;
      });
    } catch (error) {
      if ((error as { code?: string }).code === "23505") {
        throw new ConcurrencyError(streamName(stream), options.expectedVersion, options.expectedVersion + 1);
      }
      throw error;
    }
  }

  async readStream(stream: StreamRef, options: { fromVersion?: number; toVersion?: number } = {}): Promise<StoredEvent[]> {
    const rows = await this.sql.query<EventRow>(
      `select * from fc_event where stream_type = $1 and stream_id = $2 and version between $3 and $4 order by version`,
      [stream.type, stream.id, options.fromVersion ?? 1, options.toVersion ?? 2147483647],
    );
    return rows.map(toEvent);
  }

  async readAll(options: { after?: number; limit?: number } = {}): Promise<StoredEvent[]> {
    const rows = await this.sql.query<EventRow>(`select * from fc_event where position > $1 order by position limit $2`, [
      options.after ?? 0,
      options.limit ?? 500,
    ]);
    return rows.map(toEvent);
  }

  async readBack(options: { before?: number; limit?: number; type?: string; stream?: StreamRef } = {}): Promise<StoredEvent[]> {
    const params: unknown[] = [options.before ?? Number.MAX_SAFE_INTEGER];
    let text = `select * from fc_event where position < $1`;
    if (options.type) text += ` and type = $${params.push(options.type)}`;
    if (options.stream) text += ` and stream_type = $${params.push(options.stream.type)} and stream_id = $${params.push(options.stream.id)}`;
    text += ` order by position desc limit $${params.push(options.limit ?? 50)}`;
    return (await this.sql.query<EventRow>(text, params)).map(toEvent);
  }
}
