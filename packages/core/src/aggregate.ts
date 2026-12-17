import { NotFoundError } from "./errors.ts";
import type { Actor, EventLog, NewEvent, StoredEvent, StreamRef } from "./event-log.ts";

/**
 * An aggregate as a fold over its events. A use case loads it, decides new events from its state,
 * and appends them with the version it read: a concurrent write fails with a ConcurrencyError.
 */
export interface Model<S, E extends NewEvent> {
  stream: string;
  initial: S;
  evolve(state: S, event: E): S;
}

export interface Loaded<S> {
  state: S;
  version: number;
}

export async function load<S, E extends NewEvent>(log: EventLog, model: Model<S, E>, id: string): Promise<Loaded<S>> {
  const events = await log.readStream({ type: model.stream, id });
  let state = model.initial;
  for (const event of events) state = model.evolve(state, event as unknown as E);
  return { state, version: events.length };
}

export interface ExecuteOptions {
  actor?: Actor;
  correlationId?: string;
  /** Refuse when the stream has no events yet (the default for everything but creation). */
  mustExist?: boolean;
}

/** Load, decide, append: the whole write side of a use case. */
export async function execute<S, E extends NewEvent>(
  log: EventLog,
  model: Model<S, E>,
  id: string,
  decide: (state: S) => E[],
  options: ExecuteOptions = {},
): Promise<StoredEvent[]> {
  const stream: StreamRef = { type: model.stream, id };
  const { state, version } = await load(log, model, id);
  if (options.mustExist !== false && version === 0) throw new NotFoundError(`${model.stream} ${id} not found`);
  const events = decide(state);
  if (events.length === 0) return [];
  return log.append(stream, events, { expectedVersion: version, actor: options.actor, correlationId: options.correlationId });
}
