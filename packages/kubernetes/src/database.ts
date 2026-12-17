import {
  ConcurrencyError,
  actorOf,
  decodeCursor,
  encodeCursor,
  sortKey,
  streamName,
  type AppendOptions,
  type Collection,
  type CollectionDef,
  type Cursor,
  type EventLog,
  type Key,
  type NewEvent,
  type Page,
  type Query,
  type SortCondition,
  type Store,
  type StoredEvent,
  type StreamRef,
  type Versioned,
  type WriteOptions,
} from "@forecode/core";

/** The database of the Kubernetes target: PostgreSQL (CloudNativePG); locally the same SQL on PGlite. */

/** The few things the adapter needs from a PostgreSQL driver. */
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

/** Creates the tables once; safe to run on every start. */
export async function migrate(sql: SqlClient): Promise<void> {
  await sql.query(`
    create table if not exists fc_item (
      collection text collate "C" not null,
      pk text collate "C" not null,
      sk text collate "C" not null,
      value jsonb not null,
      version integer not null,
      primary key (collection, pk, sk)
    )`);
  await sql.query(`
    create table if not exists fc_index (
      collection text collate "C" not null,
      index_name text collate "C" not null,
      ipk text collate "C" not null,
      isk text collate "C" not null,
      pk text collate "C" not null,
      sk text collate "C" not null,
      primary key (collection, index_name, ipk, isk, pk, sk)
    )`);
  await sql.query(`create index if not exists fc_index_item on fc_index (collection, pk, sk)`);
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
  await sql.query(`
    create or replace function fc_event_append_only() returns trigger language plpgsql as $$
    begin raise exception 'fc_event is append-only'; end $$`);
  await sql.query(`drop trigger if exists fc_event_no_change on fc_event`);
  await sql.query(`create trigger fc_event_no_change before update or delete on fc_event for each row execute function fc_event_append_only()`);
  await sql.query(`drop trigger if exists fc_event_no_truncate on fc_event`);
  await sql.query(`create trigger fc_event_no_truncate before truncate on fc_event for each statement execute function fc_event_append_only()`);
}

/* ---------- Store ---------- */

export class PostgresStore implements Store {
  constructor(private readonly sql: SqlClient) {}
  collection<T>(def: CollectionDef<T>): Collection<T> {
    return new PostgresCollection(def, this.sql);
  }
}

function sortSql(column: string, cond: SortCondition | undefined, params: unknown[]): string {
  if (!cond) return "";
  const p = (v: string) => `$${params.push(v)}`;
  if ("equals" in cond) return ` and ${column} = ${p(cond.equals)}`;
  if ("beginsWith" in cond) return ` and starts_with(${column}, ${p(cond.beginsWith)})`;
  if ("between" in cond) return ` and ${column} between ${p(cond.between[0])} and ${p(cond.between[1])}`;
  if ("gt" in cond) return ` and ${column} > ${p(cond.gt)}`;
  if ("gte" in cond) return ` and ${column} >= ${p(cond.gte)}`;
  if ("lt" in cond) return ` and ${column} < ${p(cond.lt)}`;
  return ` and ${column} <= ${p(cond.lte)}`;
}

class PostgresCollection<T> implements Collection<T> {
  constructor(
    private readonly def: CollectionDef<T>,
    private readonly sql: SqlClient,
  ) {}

  async get(key: Key): Promise<Versioned<T> | undefined> {
    const [row] = await this.sql.query<{ value: T; version: number }>(
      `select value, version from fc_item where collection = $1 and pk = $2 and sk = $3`,
      [this.def.name, key.pk, sortKey(key)],
    );
    return row && { value: row.value, version: row.version };
  }

  async put(item: T, options: WriteOptions = {}): Promise<number> {
    const key = this.def.key(item);
    const sk = sortKey(key);
    return this.sql.transaction(async (tx) => {
      const current = await this.lock(tx, key);
      this.check(options, current);
      const version = current + 1;
      await tx.query(
        `insert into fc_item (collection, pk, sk, value, version) values ($1, $2, $3, $4::jsonb, $5)
         on conflict (collection, pk, sk) do update set value = excluded.value, version = excluded.version`,
        [this.def.name, key.pk, sk, JSON.stringify(item), version],
      );
      await tx.query(`delete from fc_index where collection = $1 and pk = $2 and sk = $3`, [this.def.name, key.pk, sk]);
      for (const [name, fn] of Object.entries(this.def.indexes)) {
        const k = fn(item);
        if (!k) continue;
        await tx.query(`insert into fc_index (collection, index_name, ipk, isk, pk, sk) values ($1, $2, $3, $4, $5, $6)`, [
          this.def.name,
          name,
          k.pk,
          sortKey(k),
          key.pk,
          sk,
        ]);
      }
      return version;
    });
  }

  async delete(key: Key, options: WriteOptions = {}): Promise<void> {
    await this.sql.transaction(async (tx) => {
      const current = await this.lock(tx, key);
      this.check(options, current);
      const args = [this.def.name, key.pk, sortKey(key)];
      await tx.query(`delete from fc_index where collection = $1 and pk = $2 and sk = $3`, args);
      await tx.query(`delete from fc_item where collection = $1 and pk = $2 and sk = $3`, args);
    });
  }

  async query(query: Query): Promise<Page<T>> {
    if (query.index && !(query.index in this.def.indexes)) throw new Error(`${this.def.name}: no index ${query.index}`);
    const desc = query.order === "desc";
    const limit = query.limit ?? 100;
    const params: unknown[] = [this.def.name, query.pk];
    const cmp = desc ? "<" : ">";
    const dir = desc ? "desc" : "asc";
    let text: string;
    if (query.index) {
      params.push(query.index);
      text =
        `select x.isk as at, i.pk, i.sk, i.value, i.version from fc_index x
         join fc_item i on i.collection = x.collection and i.pk = x.pk and i.sk = x.sk
         where x.collection = $1 and x.ipk = $2 and x.index_name = $3` + sortSql("x.isk", query.sk, params);
      if (query.after) {
        const [a, b, c] = decodeCursor(query.after);
        text += ` and (x.isk, x.pk, x.sk) ${cmp} ($${params.push(a)}, $${params.push(b)}, $${params.push(c)})`;
      }
      text += ` order by x.isk ${dir}, x.pk ${dir}, x.sk ${dir}`;
    } else {
      text = `select i.sk as at, i.pk, i.sk, i.value, i.version from fc_item i where i.collection = $1 and i.pk = $2` + sortSql("i.sk", query.sk, params);
      if (query.after) {
        const [a] = decodeCursor(query.after);
        text += ` and i.sk ${cmp} $${params.push(a)}`;
      }
      text += ` order by i.sk ${dir}`;
    }
    text += ` limit ${limit + 1}`;
    const rows = await this.sql.query<{ at: string; pk: string; sk: string; value: T; version: number }>(text, params);
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    return {
      items: page.map((r) => ({ value: r.value, version: r.version })),
      next: rows.length > limit && last ? encodeCursor([last.at, last.pk, last.sk] satisfies Cursor) : undefined,
    };
  }

  private async lock(tx: SqlClient, key: Key): Promise<number> {
    const [row] = await tx.query<{ version: number }>(
      `select version from fc_item where collection = $1 and pk = $2 and sk = $3 for update`,
      [this.def.name, key.pk, sortKey(key)],
    );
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
        // Appends are serialized, so positions commit in order and a reader never skips one.
        await tx.query(`select pg_advisory_xact_lock(hashtext('fc_event'))`);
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
             values ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8) returning *`,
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
}
