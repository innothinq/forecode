/**
 * Read models and state by fields: a collection names the field (or two) that identifies an item and
 * the fields it is found by. Every adapter turns that into its database: PostgreSQL a table with a
 * column and an index per field, DynamoDB a table with a global secondary index per field, memory a
 * map. Anything a declared field cannot answer (full text, several filters) belongs to search.
 */

export type Scalar = string | number | boolean;

/** The fields of T that hold a scalar, so they can be a key, an index or an order. */
export type FieldOf<T> = { [K in keyof T & string]-?: NonNullable<T[K]> extends Scalar ? K : never }[keyof T & string];

/** How a field is stored and ordered in every database; `text` unless declared. */
export type FieldType = "text" | "number" | "boolean";

export interface IndexDef<T> {
  /** The field the items are ordered by; without it, by the key. */
  readonly order?: FieldOf<T>;
}

export interface CollectionDef<T> {
  readonly name: string;
  /** One field, or two: the items of the first, ordered by the second (a stream of versions, verses of a sura). */
  readonly key: readonly FieldOf<T>[];
  readonly indexes: Readonly<Partial<Record<FieldOf<T>, IndexDef<T>>>>;
  readonly types: Readonly<Partial<Record<FieldOf<T>, FieldType>>>;
}

export function defineCollection<T>(def: {
  name: string;
  key: FieldOf<T> | [FieldOf<T>, FieldOf<T>];
  /** The fields an item is found by. An item without the field (or its order) is not in that index. */
  indexes?: Partial<Record<FieldOf<T>, IndexDef<T>>>;
  /** The type of key, index and order fields that are not text. */
  types?: Partial<Record<FieldOf<T>, FieldType>>;
}): CollectionDef<T> {
  if (!/^[a-z][a-z0-9_]*$/.test(def.name)) {
    throw new Error(`collection name "${def.name}": lower case letters, digits and _ only`);
  }
  const key = (Array.isArray(def.key) ? def.key : [def.key]) as FieldOf<T>[];
  const indexes = (def.indexes ?? {}) as Partial<Record<FieldOf<T>, IndexDef<T>>>;
  for (const field of [...key, ...Object.keys(indexes), ...Object.values<IndexDef<T> | undefined>(indexes).map((i) => i?.order)]) {
    if (field !== undefined && !/^[A-Za-z][A-Za-z0-9]*$/.test(field)) throw new Error(`${def.name}: field "${field}": letters and digits only`);
  }
  return { name: def.name, key, indexes, types: (def.types ?? {}) as Partial<Record<FieldOf<T>, FieldType>> };
}

export interface Versioned<T> {
  value: T;
  /** 1 after the first put, +1 on every put. */
  version: number;
}

/** A condition on the order of a find. */
export type Range =
  | { equals: Scalar }
  | { beginsWith: string }
  | { between: [Scalar, Scalar] }
  | { gt: Scalar }
  | { gte: Scalar }
  | { lt: Scalar }
  | { lte: Scalar };

export interface FindOptions {
  /** A condition on the order field. */
  range?: Range;
  order?: "asc" | "desc";
  limit?: number;
  /** The `next` of the previous page. */
  after?: string;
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
  /** The item with these key fields. */
  get(key: Partial<T>): Promise<Versioned<T> | undefined>;
  /** Stores the item under its key and returns its new version. */
  put(item: T, options?: WriteOptions): Promise<number>;
  delete(key: Partial<T>, options?: WriteOptions): Promise<void>;
  /**
   * The items with one field equal to a value: an indexed field, or the first of two key fields;
   * in the order of the index (or the second key field), then by key.
   */
  find(where: Partial<T>, options?: FindOptions): Promise<Page<T>>;
  /** Every item in the order of the key, page by page: for inspection and migrations, not for the domain. */
  scan(options?: { limit?: number; after?: string }): Promise<Page<T>>;
  /** How many items there are. */
  count(): Promise<number>;
}

export interface Store {
  collection<T>(def: CollectionDef<T>): Collection<T>;
}

/* ---------- helpers shared by the adapters ---------- */

/** A field and its type, for the columns (or attributes) a database keeps besides the item. */
export interface Column {
  field: string;
  type: FieldType;
}

/** The key fields first, then every indexed and order field, each once. */
export function columnsOf(def: CollectionDef<unknown>): Column[] {
  const fields = new Set<string>(def.key);
  for (const [field, index] of Object.entries<IndexDef<unknown> | undefined>(def.indexes as never)) {
    fields.add(field);
    if (index?.order) fields.add(index.order);
  }
  const types = def.types as Record<string, FieldType | undefined>;
  return [...fields].map((field) => ({ field, type: types[field] ?? "text" }));
}

/** Checks that the fields an item is stored by have their declared types, and that the key is complete. */
export function checkItem(def: CollectionDef<unknown>, item: unknown): void {
  const record = item as Record<string, unknown>;
  for (const { field, type } of columnsOf(def)) {
    const value = record[field];
    if (value === undefined || value === null) {
      if ((def.key as readonly string[]).includes(field)) throw new Error(`${def.name}: key field "${String(field)}" is missing`);
      continue;
    }
    const actual = typeof value === "string" ? "text" : typeof value;
    if (actual !== type) {
      throw new Error(`${def.name}: "${field}" is ${actual === "text" ? "text" : actual}; declare types: { ${field}: "${actual}" } or store ${type}`);
    }
  }
}

/** The values of the key fields of an item or a key. */
export function keyOf(def: CollectionDef<unknown>, key: unknown): Scalar[] {
  const record = key as Record<string, unknown>;
  return def.key.map((field) => {
    const value = record[field as string];
    if (value === undefined || value === null) throw new Error(`${def.name}: key field "${String(field)}" is missing`);
    return value as Scalar;
  });
}

/** What a find reads: the field it compares, the field it orders by, and the fields after that (the key). */
export interface FindPlan {
  field: string;
  value: Scalar;
  order?: string;
  /** Order field (if any) then key fields: the position of an item in the result. */
  position: string[];
}

export function planFind(def: CollectionDef<unknown>, where: unknown, range?: Range): FindPlan {
  const entries = Object.entries(where as Record<string, unknown>).filter(([, v]) => v !== undefined);
  if (entries.length !== 1) throw new Error(`${def.name}: find by exactly one field (a search finds by several)`);
  const [field, value] = entries[0] as [string, Scalar];
  const key = def.key as readonly string[];
  const index = (def.indexes as Record<string, IndexDef<unknown> | undefined>)[field];
  let order: string | undefined;
  if (field === key[0]) order = key[1];
  else if (index) order = index.order;
  else throw new Error(`${def.name}: "${field}" is not indexed; declare indexes: { ${field}: {} }`);
  if (range && !order) throw new Error(`${def.name}: a range needs an order; declare indexes: { ${field}: { order: … } }`);
  const position = [...(order ? [order] : []), ...key.filter((k) => k !== order && k !== field)];
  return { field, value, order, position };
}

/** Orders like every database: numbers by value, text by code unit (PostgreSQL collate "C"), false before true. */
export function compareValues(a: Scalar, b: Scalar): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function compareRows(a: Scalar[], b: Scalar[]): number {
  for (let i = 0; i < a.length; i++) {
    const c = compareValues(a[i]!, b[i]!);
    if (c !== 0) return c;
  }
  return 0;
}

export function inRange(value: Scalar, range: Range | undefined): boolean {
  if (!range) return true;
  if ("equals" in range) return value === range.equals;
  if ("beginsWith" in range) return typeof value === "string" && value.startsWith(range.beginsWith);
  if ("between" in range) return value >= range.between[0] && value <= range.between[1];
  if ("gt" in range) return value > range.gt;
  if ("gte" in range) return value >= range.gte;
  if ("lt" in range) return value < range.lt;
  return value <= range.lte;
}

/** A cursor is the position of the last item of a page. */
export function encodeCursor(position: Scalar[]): string {
  return Buffer.from(JSON.stringify(position)).toString("base64url");
}

export function decodeCursor(token: string, length: number): Scalar[] {
  const value: unknown = JSON.parse(Buffer.from(token, "base64url").toString());
  if (!Array.isArray(value) || value.length !== length || !value.every((v) => ["string", "number", "boolean"].includes(typeof v))) {
    throw new Error("invalid cursor");
  }
  return value as Scalar[];
}

/** snake_case of a field, for columns: createdAt → created_at. */
export const columnName = (field: string): string => field.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
