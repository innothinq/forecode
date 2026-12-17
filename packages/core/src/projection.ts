import { defineCollection, type Store } from "./collection.ts";
import type { EventLog, StoredEvent } from "./event-log.ts";

/**
 * A projection turns events into a read model. Handlers run at least once per event, so they must be
 * idempotent: put the resulting state, don't add to it.
 */
export interface Projection {
  name: string;
  handlers: Record<string, (event: StoredEvent, store: Store) => Promise<void>>;
  /** Removes the read model before a rebuild. */
  reset?: (store: Store) => Promise<void>;
}

export function defineProjection(projection: Projection): Projection {
  return projection;
}

const checkpoints = defineCollection<{ projection: string; position: number }>({
  name: "fc_checkpoint",
  key: (c) => ({ pk: c.projection }),
});

/** Follows the log and applies each projection from its own checkpoint. */
export class Projector {
  constructor(
    private readonly log: EventLog,
    private readonly store: Store,
    private readonly projections: Projection[],
    private readonly batch = 500,
  ) {}

  /** Applies everything appended so far; returns the number of events handled. */
  async catchUp(): Promise<number> {
    let handled = 0;
    for (const projection of this.projections) handled += await this.run(projection);
    return handled;
  }

  async rebuild(name: string): Promise<number> {
    const projection = this.projections.find((p) => p.name === name);
    if (!projection) throw new Error(`no projection ${name}`);
    await projection.reset?.(this.store);
    await this.store.collection(checkpoints).delete({ pk: name });
    return this.run(projection);
  }

  private async run(projection: Projection): Promise<number> {
    const cps = this.store.collection(checkpoints);
    let position = (await cps.get({ pk: projection.name }))?.value.position ?? 0;
    let handled = 0;
    for (;;) {
      const events = await this.log.readAll({ after: position, limit: this.batch });
      if (events.length === 0) return handled;
      for (const event of events) {
        await projection.handlers[event.type]?.(event, this.store);
        position = event.position;
        handled++;
      }
      await cps.put({ projection: projection.name, position });
    }
  }
}
