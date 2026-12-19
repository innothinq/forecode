import { defineCollection, Projector, type CollectionDef, type EventLog, type Projection, type StoredEvent, type Store } from "@forecode/core";

/**
 * A read model with versions. Every version is a projection of the event log, so any of them can be
 * rebuilt from it; a step from version n to n+1 may also ship snapshot migrations, `up` and `down`, that
 * turn the stored items of one version into the other's, much faster than re-projecting a long log.
 */
export interface ReadModelVersion {
  version: number;
  /** Named as the read model: the checkpoint carries over from version to version. */
  projection: Projection;
  /** An item of the version before into one of this version, or undefined to drop it. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- an item of the version before
  up?: (item: any) => unknown;
  /** An item of this version back into one of the version before, or undefined to drop it. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- an item of this version
  down?: (item: any) => unknown;
}

export interface ReadModel {
  name: string;
  collection: CollectionDef<unknown>;
  /** 1, 2, 3 … in order. */
  versions: ReadModelVersion[];
  /**
   * The projection the service runs (`new Projector(log, store, [model.projection])`): the active
   * version's, whichever that is in this deployment.
   */
  projection: Projection;
}

const active = defineCollection<{ name: string; version: number }>({ name: "fc_read_model", key: "name", types: { version: "number" } });

/** The version a deployment's read model is at: as last migrated, else the newest. */
export async function versionOf(store: Store, model: ReadModel): Promise<number> {
  return (await store.collection(active).get({ name: model.name }))?.value.version ?? model.versions.at(-1)!.version;
}

async function clear(store: Store, collection: CollectionDef<unknown>): Promise<void> {
  const items = store.collection(collection);
  for (;;) {
    const page = await items.scan({ limit: 500 });
    if (page.items.length === 0) return;
    for (const { value } of page.items) await items.delete(value as never);
  }
}

export function defineReadModel<T>(def: { name: string; collection: CollectionDef<T>; versions: ReadModelVersion[] }): ReadModel {
  if (def.versions.length === 0) throw new Error(`read model ${def.name}: at least one version`);
  def.versions.forEach((v, i) => {
    if (v.version !== i + 1) throw new Error(`read model ${def.name}: versions 1, 2, 3 … in order`);
    if (v.projection.name !== def.name) throw new Error(`read model ${def.name}: version ${v.version} projects as "${v.projection.name}"`);
  });
  const collection = def.collection as CollectionDef<unknown>;
  const model: ReadModel = { name: def.name, collection, versions: def.versions, projection: undefined as never };
  const current = async (store: Store) => def.versions[(await versionOf(store, model)) - 1]!;
  const types = [...new Set(def.versions.flatMap((v) => Object.keys(v.projection.handlers)))];
  model.projection = {
    name: def.name,
    handlers: Object.fromEntries(
      types.map((type) => [type, async (event: StoredEvent, store: Store) => (await current(store)).projection.handlers[type]?.(event, store)]),
    ),
    reset: async (store) => {
      const version = await current(store);
      await (version.projection.reset ? version.projection.reset(store) : clear(store, collection));
    },
  };
  return model;
}

/* ---------- migrations ---------- */

export type MigrationMode = "snapshot" | "rebuild";

export interface MigrationPlan {
  from: number;
  to: number;
  mode: MigrationMode;
  /** The steps it crosses, in the order they run. */
  steps: { from: number; to: number }[];
}

/** Whether the step from the version before into this one has snapshot migrations both ways. */
export const hasSnapshot = (version: ReadModelVersion): boolean => Boolean(version.up && version.down);

/**
 * How a read model moves between versions: by the snapshot migrations of every step between them when
 * each has one, else rebuilt at the target from the event log. The same rule as the platform's plan.
 */
export function planMigration(model: ReadModel, from: number, to: number): MigrationPlan {
  if (!model.versions.some((v) => v.version === to)) throw new MigrationError(`read model ${model.name} has no version ${to}`);
  if (from === to) throw new MigrationError(`read model ${model.name} is at version ${to} already`);
  const [low, high] = from < to ? [from, to] : [to, from];
  const crossed = model.versions.filter((v) => v.version > low && v.version <= high);
  const steps = crossed.map((v) => ({ from: v.version - 1, to: v.version }));
  return {
    from,
    to,
    mode: crossed.every(hasSnapshot) ? "snapshot" : "rebuild",
    steps: from < to ? steps : steps.reverse().map((s) => ({ from: s.to, to: s.from })),
  };
}

/** A migration that cannot run: an unknown version or the current one. */
export class MigrationError extends Error {
  override readonly name = "MigrationError";
}

/**
 * Moves a read model to a version: step by step through the snapshot migrations, or, when a step has
 * none, rebuilt at the target from the log. Each step reads all items before it writes, so an item
 * whose key changes is migrated once.
 */
export async function migrateReadModel(ports: { store: Store; log: EventLog }, model: ReadModel, to: number): Promise<MigrationPlan> {
  const plan = planMigration(model, await versionOf(ports.store, model), to);
  if (plan.mode === "rebuild") {
    await ports.store.collection(active).put({ name: model.name, version: to });
    await new Projector(ports.log, ports.store, [model.projection]).rebuild(model.name);
    return plan;
  }
  const items = ports.store.collection(model.collection);
  for (const step of plan.steps) {
    const migrate = step.to > step.from ? model.versions[step.to - 1]!.up! : model.versions[step.from - 1]!.down!;
    const all: unknown[] = [];
    let after: string | undefined;
    do {
      const page = await items.scan({ limit: 500, after });
      all.push(...page.items.map((i) => i.value));
      after = page.next;
    } while (after);
    for (const item of all) {
      const next = migrate(item);
      await items.delete(item as never);
      if (next !== undefined) await items.put(next as never);
    }
    await ports.store.collection(active).put({ name: model.name, version: step.to });
  }
  return plan;
}
