import {
  ConditionalCheckFailedException,
  CreateTableCommand,
  GetItemCommand,
  QueryCommand,
  TransactionCanceledException,
  TransactWriteItemsCommand,
  waitUntilTableExists,
  type DynamoDBClient,
  type QueryCommandInput,
  type TransactWriteItem,
} from "@aws-sdk/client-dynamodb";
import { marshall, unmarshall } from "@aws-sdk/util-dynamodb";
import {
  actorOf,
  checkItem,
  ConcurrencyError,
  decodeCursor,
  encodeCursor,
  keyOf,
  planFind,
  streamName,
  type AppendOptions,
  type Collection,
  type CollectionDef,
  type EventLog,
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

/**
 * PROTOTYPE, not published: do the ports hold on a database that is not SQL? See README.md.
 *
 * One table, `pk` and `sk`. An item is stored once under its key and once per way it is found (an entry),
 * all in one transaction. Global secondary indexes would be the usual way, but they follow later, and the
 * contract says a find sees the put before it.
 */

const END = "\u0000";
const AFTER_END = "\u0001";

/** A scalar as text that sorts as the value does; each part ends with the lowest character, so tuples sort too. */
function sortable(value: Scalar): string {
  if (typeof value === "string") return value;
  if (typeof value === "boolean") return value ? "1" : "0";
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, value === 0 ? 0 : value); // no -0
  const bits = view.getBigUint64(0);
  const ordered = bits >> 63n ? ~bits & 0xffffffffffffffffn : bits | (1n << 63n);
  return ordered.toString(16).padStart(16, "0");
}
const tuple = (values: Scalar[]) => values.map((v) => sortable(v) + END).join("") || END;

export async function createTable(db: DynamoDBClient, table: string): Promise<void> {
  await db.send(
    new CreateTableCommand({
      TableName: table,
      BillingMode: "PAY_PER_REQUEST",
      AttributeDefinitions: [{ AttributeName: "pk", AttributeType: "S" }, { AttributeName: "sk", AttributeType: "S" }],
      KeySchema: [{ AttributeName: "pk", KeyType: "HASH" }, { AttributeName: "sk", KeyType: "RANGE" }],
    }),
  );
  await waitUntilTableExists({ client: db, maxWaitTime: 30, minDelay: 1 }, { TableName: table });
}

const pause = (attempt: number) => new Promise((done) => setTimeout(done, Math.random() * 20 * 2 ** Math.min(attempt, 5)));
const TRIES = 12;

/** The reasons a transaction was refused, one per item; anything else is thrown on. */
function refused(error: unknown): (string | undefined)[] {
  if (error instanceof TransactionCanceledException) return (error.CancellationReasons ?? []).map((r) => r.Code);
  if (error instanceof ConditionalCheckFailedException) return ["ConditionalCheckFailed"];
  throw error;
}

/* ---------- Store ---------- */

export class DynamoStore implements Store {
  constructor(
    private readonly db: DynamoDBClient,
    private readonly table: string,
  ) {}
  collection<T>(def: CollectionDef<T>): Collection<T> {
    return new DynamoCollection(this.db, this.table, def as CollectionDef<unknown>) as Collection<T>;
  }
}

interface Place {
  pk: string;
  sk: string;
}

class DynamoCollection implements Collection<unknown> {
  constructor(
    private readonly db: DynamoDBClient,
    private readonly table: string,
    private readonly def: CollectionDef<unknown>,
  ) {}

  private main(key: unknown): Place {
    return { pk: `c|${this.def.name}|k|${tuple(keyOf(this.def, key))}`, sk: "-" };
  }
  private partition(field: string, value: Scalar): string {
    return `c|${this.def.name}|f|${field}|${sortable(value)}`;
  }

  /** Everywhere an item is found besides its key: the list of all, its first key field, each index it is in. */
  private entries(item: Record<string, Scalar | undefined>): Place[] {
    const places: Place[] = [{ pk: `c|${this.def.name}|all`, sk: tuple(keyOf(this.def, item)) }];
    for (const field of new Set([(this.def.key as readonly string[])[0]!, ...Object.keys(this.def.indexes)])) {
      const plan = planFind(this.def, { [field]: item[field] ?? "" });
      const position = plan.position.map((f) => item[f]);
      const value = item[field];
      if (value === undefined || value === null || position.some((v) => v === undefined || v === null)) continue;
      places.push({ pk: this.partition(field, value), sk: tuple(position as Scalar[]) });
    }
    return places;
  }

  async get(key: unknown): Promise<Versioned<unknown> | undefined> {
    const { Item } = await this.db.send(new GetItemCommand({ TableName: this.table, Key: marshall(this.main(key)), ConsistentRead: true }));
    return Item && this.read(unmarshall(Item));
  }

  private read(row: Record<string, unknown>): Versioned<unknown> {
    return { value: JSON.parse(row.data as string), version: row.version as number };
  }

  async put(item: unknown, options: WriteOptions = {}): Promise<number> {
    checkItem(this.def, item);
    return this.write(item, options, item as Record<string, Scalar | undefined>);
  }

  async delete(key: unknown, options: WriteOptions = {}): Promise<void> {
    await this.write(key, options, undefined);
  }

  private async write(key: unknown, options: WriteOptions, next: Record<string, Scalar | undefined> | undefined): Promise<number> {
    for (let attempt = 0; attempt < TRIES; attempt++) {
      const current = await this.get(key);
      const version = current?.version ?? 0;
      if (options.expectedVersion !== undefined && options.expectedVersion !== version) {
        throw new ConcurrencyError(this.def.name, options.expectedVersion, version);
      }
      if (!current && !next) return 0;
      const before = current ? this.entries(current.value as Record<string, Scalar>) : [];
      const after = next ? this.entries(next) : [];
      const kept = new Set(after.map((p) => `${p.pk}\n${p.sk}`));
      const condition = current
        ? { ConditionExpression: "version = :v", ExpressionAttributeValues: marshall({ ":v": version }) }
        : { ConditionExpression: "attribute_not_exists(pk)" };
      const row = { data: JSON.stringify(next), version: version + 1 };
      const put = (place: Place) => ({ TableName: this.table, Item: marshall({ ...place, ...row }) });
      const remove = (place: Place) => ({ TableName: this.table, Key: marshall(place) });
      const items: TransactWriteItem[] = [
        next ? { Put: { ...put(this.main(key)), ...condition } } : { Delete: { ...remove(this.main(key)), ...condition } },
        ...before.filter((p) => !kept.has(`${p.pk}\n${p.sk}`)).map((p) => ({ Delete: remove(p) })),
        ...after.map((p) => ({ Put: put(p) })),
      ];
      try {
        await this.db.send(new TransactWriteItemsCommand({ TransactItems: items }));
        return version + 1;
      } catch (error) {
        refused(error); // someone else wrote: look again
        await pause(attempt);
      }
    }
    throw new Error(`${this.def.name}: too many writers of one item`);
  }

  async find(where: unknown, options: FindOptions = {}): Promise<Page<unknown>> {
    const plan = planFind(this.def, where, options.range);
    const after = options.after === undefined ? undefined : tuple(decodeCursor(options.after, plan.position.length));
    return this.page(this.partition(plan.field, plan.value), plan.position, { ...options, after });
  }

  async scan(options: { limit?: number; after?: string } = {}): Promise<Page<unknown>> {
    const position = this.def.key as readonly string[];
    const after = options.after === undefined ? undefined : tuple(decodeCursor(options.after, position.length));
    return this.page(`c|${this.def.name}|all`, position, { ...options, after });
  }

  private async page(pk: string, position: readonly string[], options: FindOptions): Promise<Page<unknown>> {
    const limit = options.limit ?? 100;
    const range = rangeOf(options.range);
    const rows = await query(this.db, limit + 1, {
      TableName: this.table,
      ConsistentRead: true,
      ScanIndexForward: options.order !== "desc",
      KeyConditionExpression: `pk = :pk${range.text}`,
      ExpressionAttributeValues: marshall({ ":pk": pk, ...range.values }),
      ...(options.after === undefined ? {} : { ExclusiveStartKey: marshall({ pk, sk: options.after }) }),
    });
    const items = rows.slice(0, limit).map((r) => this.read(r));
    const last = items.at(-1)?.value as Record<string, Scalar> | undefined;
    return { items, next: rows.length > limit && last ? encodeCursor(position.map((f) => last[f]!)) : undefined };
  }

  async count(): Promise<number> {
    let n = 0;
    let from: QueryCommandInput["ExclusiveStartKey"];
    do {
      const page = await this.db.send(
        new QueryCommand({ TableName: this.table, ConsistentRead: true, Select: "COUNT", KeyConditionExpression: "pk = :pk", ExpressionAttributeValues: marshall({ ":pk": `c|${this.def.name}|all` }), ExclusiveStartKey: from }),
      );
      n += page.Count ?? 0;
      from = page.LastEvaluatedKey;
    } while (from);
    return n;
  }
}

function rangeOf(range: Range | undefined): { text: string; values: Record<string, string> } {
  if (!range) return { text: "", values: {} };
  const at = (v: Scalar) => sortable(v) + END;
  const past = (v: Scalar) => sortable(v) + AFTER_END;
  if ("equals" in range) return { text: " and begins_with(sk, :a)", values: { ":a": at(range.equals) } };
  if ("beginsWith" in range) return range.beginsWith === "" ? { text: "", values: {} } : { text: " and begins_with(sk, :a)", values: { ":a": range.beginsWith } };
  if ("between" in range) {
    const [a, b] = [at(range.between[0]), past(range.between[1])];
    // DynamoDB refuses bounds the wrong way round; nothing is between them.
    return a <= b ? { text: " and sk between :a and :b", values: { ":a": a, ":b": b } } : { text: " and sk < :a", values: { ":a": END } };
  }
  if ("gt" in range) return { text: " and sk >= :a", values: { ":a": past(range.gt) } };
  if ("gte" in range) return { text: " and sk >= :a", values: { ":a": at(range.gte) } };
  if ("lt" in range) return { text: " and sk < :a", values: { ":a": at(range.lt) } };
  return { text: " and sk < :a", values: { ":a": past(range.lte) } };
}

/** Up to `limit` rows; DynamoDB ends a page at 1 MB, whatever the limit. */
async function query(db: DynamoDBClient, limit: number, input: QueryCommandInput): Promise<Record<string, unknown>[]> {
  const rows: Record<string, unknown>[] = [];
  let from = input.ExclusiveStartKey;
  do {
    const page = await db.send(new QueryCommand({ ...input, Limit: Math.min(limit - rows.length, 1000), ExclusiveStartKey: from }));
    rows.push(...(page.Items ?? []).map((i) => unmarshall(i)));
    from = page.LastEvaluatedKey;
  } while (from && rows.length < limit);
  return rows;
}

/* ---------- EventLog ---------- */

const HEAD: Place = { pk: "e|head", sk: "-" };
const number = (n: number) => String(n).padStart(16, "0");
/** A transaction has at most 100 items: the head, the version before, and three entries per event. */
const MAX_EVENTS = 32;

/**
 * The log: every event under its stream, in the order of all, and by type. One item, the head, holds the last
 * position; each append moves it in its transaction, so positions are gapless and a reader skips none.
 */
export class DynamoEventLog implements EventLog {
  constructor(
    private readonly db: DynamoDBClient,
    private readonly table: string,
  ) {}

  async append(stream: StreamRef, events: NewEvent[], options: AppendOptions): Promise<StoredEvent[]> {
    if (events.length > MAX_EVENTS) throw new Error(`at most ${MAX_EVENTS} events at once`);
    const name = streamName(stream);
    for (let attempt = 0; attempt < TRIES; attempt++) {
      const [last] = await this.stream(name, { limit: 1, desc: true });
      const version = last?.version ?? 0;
      if (version !== options.expectedVersion) throw new ConcurrencyError(name, options.expectedVersion, version);
      if (events.length === 0) return [];
      const { Item } = await this.db.send(new GetItemCommand({ TableName: this.table, Key: marshall(HEAD), ConsistentRead: true }));
      const head = Item ? (unmarshall(Item).position as number) : 0;
      const at = new Date().toISOString();
      const stored = events.map(
        (event, i): StoredEvent => ({
          position: head + i + 1,
          stream: { type: stream.type, id: stream.id },
          version: version + i + 1,
          type: event.type,
          schemaVersion: event.schemaVersion ?? 1,
          payload: JSON.parse(JSON.stringify(event.payload)),
          ...(options.actor ? { actor: actorOf(options.actor) } : {}),
          ...(options.correlationId ? { correlationId: options.correlationId } : {}),
          at,
        }),
      );
      const once = (place: Place, event: StoredEvent): TransactWriteItem => ({
        Put: { TableName: this.table, Item: marshall({ ...place, event: JSON.stringify(event), position: event.position }), ConditionExpression: "attribute_not_exists(pk)" },
      });
      try {
        await this.db.send(
          new TransactWriteItemsCommand({
            TransactItems: [
              {
                Put: {
                  TableName: this.table,
                  Item: marshall({ ...HEAD, position: head + events.length }),
                  ...(head ? { ConditionExpression: "#p = :p", ExpressionAttributeNames: { "#p": "position" }, ExpressionAttributeValues: marshall({ ":p": head }) } : { ConditionExpression: "attribute_not_exists(pk)" }),
                },
              },
              ...stored.flatMap((e) => [
                once({ pk: `e|s|${name}`, sk: number(e.version) }, e),
                once({ pk: "e|all", sk: number(e.position) }, e),
                once({ pk: `e|t|${e.type}`, sk: number(e.position) }, e),
              ]),
            ],
          }),
        );
        return stored;
      } catch (error) {
        refused(error); // another append moved the head: again, unless it was on this stream
        await pause(attempt);
      }
    }
    throw new Error("event log: too many writers at once");
  }

  private async stream(name: string, options: { from?: number; to?: number; limit: number; desc?: boolean }): Promise<StoredEvent[]> {
    const rows = await query(this.db, options.limit, {
      TableName: this.table,
      ConsistentRead: true,
      ScanIndexForward: !options.desc,
      KeyConditionExpression: "pk = :pk and sk between :a and :b",
      ExpressionAttributeValues: marshall({ ":pk": `e|s|${name}`, ":a": number(options.from ?? 1), ":b": number(options.to ?? Number.MAX_SAFE_INTEGER) }),
    });
    return rows.map((r) => JSON.parse(r.event as string) as StoredEvent);
  }

  async readStream(stream: StreamRef, options: { fromVersion?: number; toVersion?: number } = {}): Promise<StoredEvent[]> {
    const [from, to] = [options.fromVersion ?? 1, options.toVersion ?? Number.MAX_SAFE_INTEGER];
    return from > to ? [] : this.stream(streamName(stream), { from, to, limit: Number.MAX_SAFE_INTEGER });
  }

  async readAll(options: { after?: number; limit?: number } = {}): Promise<StoredEvent[]> {
    const rows = await query(this.db, options.limit ?? 500, {
      TableName: this.table,
      ConsistentRead: true,
      KeyConditionExpression: "pk = :pk and sk > :a",
      ExpressionAttributeValues: marshall({ ":pk": "e|all", ":a": number(options.after ?? 0) }),
    });
    return rows.map((r) => JSON.parse(r.event as string) as StoredEvent);
  }

  async readBack(options: { before?: number; limit?: number; type?: string; stream?: StreamRef } = {}): Promise<StoredEvent[]> {
    const limit = options.limit ?? 50;
    const before = options.before ?? Number.MAX_SAFE_INTEGER;
    if (options.stream) {
      const events = await this.stream(streamName(options.stream), { limit: Number.MAX_SAFE_INTEGER, desc: true });
      return events.filter((e) => e.position < before && (!options.type || e.type === options.type)).slice(0, limit);
    }
    const rows = await query(this.db, limit, {
      TableName: this.table,
      ConsistentRead: true,
      ScanIndexForward: false,
      KeyConditionExpression: "pk = :pk and sk < :b",
      ExpressionAttributeValues: marshall({ ":pk": options.type ? `e|t|${options.type}` : "e|all", ":b": number(before) }),
    });
    return rows.map((r) => JSON.parse(r.event as string) as StoredEvent);
  }
}

