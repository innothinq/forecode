/**
 * Data by access pattern: a collection is declared with the keys it is read by, the way DynamoDB is
 * modelled (partition key, sort key, secondary indexes). Every adapter (memory, PostgreSQL, DynamoDB)
 * implements the same contract; a query that has no key or index needs a read model of its own.
 */

export type Key = { pk: string; sk?: string };

export interface CollectionDef<T> {
  readonly name: string;
  readonly key: (item: T) => Key;
  /** Secondary indexes; an item for which the function returns undefined is not in that index. */
  readonly indexes: Readonly<Record<string, (item: T) => Key | undefined>>;
}

export function defineCollection<T>(def: {
  name: string;
  key: (item: T) => Key;
  indexes?: Record<string, (item: T) => Key | undefined>;
}): CollectionDef<T> {
  if (!/^[a-z][a-z0-9_]*$/.test(def.name)) {
    throw new Error(`collection name "${def.name}": lower case letters, digits and _ only`);
  }
  return { name: def.name, key: def.key, indexes: def.indexes ?? {} };
}

export interface Versioned<T> {
  value: T;
  /** 1 after the first put, +1 on every put. */
  version: number;
}

export type SortCondition =
  | { equals: string }
  | { beginsWith: string }
  | { between: [string, string] }
  | { gt: string }
  | { gte: string }
  | { lt: string }
  | { lte: string };

export interface Query {
  /** A secondary index; without it the primary key is queried. */
  index?: string;
  pk: string;
  sk?: SortCondition;
  limit?: number;
  /** The `next` of the previous page. */
  after?: string;
  order?: "asc" | "desc";
}

export interface Page<T> {
  items: Versioned<T>[];
  /** Present when there may be more items. */
  next?: string;
}

export interface WriteOptions {
  /** 0: the item must not exist yet; n: the stored item must have version n. */
  expectedVersion?: number;
}

export interface Collection<T> {
  get(key: Key): Promise<Versioned<T> | undefined>;
  /** Stores the item under its key and returns its new version. */
  put(item: T, options?: WriteOptions): Promise<number>;
  delete(key: Key, options?: WriteOptions): Promise<void>;
  query(query: Query): Promise<Page<T>>;
}

export interface Store {
  collection<T>(def: CollectionDef<T>): Collection<T>;
}

/* ---------- helpers shared by the adapters ---------- */

export const sortKey = (key: Key): string => key.sk ?? "";

export function matchesSort(sk: string, cond: SortCondition | undefined): boolean {
  if (!cond) return true;
  if ("equals" in cond) return sk === cond.equals;
  if ("beginsWith" in cond) return sk.startsWith(cond.beginsWith);
  if ("between" in cond) return sk >= cond.between[0] && sk <= cond.between[1];
  if ("gt" in cond) return sk > cond.gt;
  if ("gte" in cond) return sk >= cond.gte;
  if ("lt" in cond) return sk < cond.lt;
  return sk <= cond.lte;
}

/** A cursor is the sort position of the last item of a page: [sort key, pk, sk]. */
export type Cursor = [string, string, string];

export function encodeCursor(cursor: Cursor): string {
  return Buffer.from(JSON.stringify(cursor)).toString("base64url");
}

export function decodeCursor(token: string): Cursor {
  const value: unknown = JSON.parse(Buffer.from(token, "base64url").toString());
  if (!Array.isArray(value) || value.length !== 3 || !value.every((v) => typeof v === "string")) {
    throw new Error("invalid cursor");
  }
  return value as Cursor;
}

export function compareCursor(a: Cursor, b: Cursor): number {
  for (let i = 0; i < 3; i++) {
    if (a[i]! < b[i]!) return -1;
    if (a[i]! > b[i]!) return 1;
  }
  return 0;
}
