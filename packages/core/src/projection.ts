import { defineCollection, type Store } from "./collection.ts";
import type { EventLog, StoredEvent } from "./event-log.ts";
import type { EventBus } from "./ports.ts";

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

/**
 * Sends integration events out from the event log, which is the outbox: a change and its event cannot
 * part. Give it to the projector beside the read models. Each function makes the event of a stored one,
 * or none; IDs and versions, not content. `since` leaves out what happened before the service had a bus.
 */
export function relay(
  bus: EventBus,
  options: { name?: string; since: Date; events: Record<string, (event: StoredEvent) => { subject: string; message: unknown } | undefined> },
): Projection {
  const since = options.since.toISOString();
  return {
    name: options.name ?? "fc_relay",
    handlers: Object.fromEntries(
      Object.entries(options.events).map(([type, make]) => [
        type,
        async (event: StoredEvent) => {
          const out = event.at < since ? undefined : make(event);
          if (out) await bus.publish(out.subject, out.message, { id: `${event.stream.type}:${event.stream.id}:${event.version}:${out.subject}` });
        },
      ]),
    ),
  };
}

const checkpoints = defineCollection<{ projection: string; position: number }>({
  name: "fc_checkpoint",
  key: "projection",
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
    await this.store.collection(checkpoints).delete({ projection: name });
    return this.run(projection);
  }

  private async run(projection: Projection): Promise<number> {
    const cps = this.store.collection(checkpoints);
    let position = (await cps.get({ projection: projection.name }))?.value.position ?? 0;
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
