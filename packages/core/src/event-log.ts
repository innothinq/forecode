/**
 * The event log: every change of a service is an event, appended and never changed. Read models are
 * projections of it, history is read from it, integration events go out from it.
 */

/** A person, an AI with a person's token, or another service (its deployment's ID, or an API token's). */
export type Origin = "person" | "ai" | "service";

export interface Actor {
  id: string;
  origin: Origin;
  /** The personal token an AI acted with. */
  token?: string;
  /** A service calls only these functions (`readings.mine`); `handler` and `mcp` refuse any other. */
  functions?: readonly string[];
}

export interface StreamRef {
  type: string;
  id: string;
}

export interface NewEvent<P = unknown> {
  type: string;
  payload: P;
  schemaVersion?: number;
}

export interface StoredEvent<P = unknown> {
  /** Global order over all streams, increasing. A reader that has seen a position has seen every one before it. */
  position: number;
  stream: StreamRef;
  /** 1, 2, 3 … within the stream. */
  version: number;
  type: string;
  schemaVersion: number;
  payload: P;
  actor?: Actor;
  correlationId?: string;
  /** ISO 8601, UTC. */
  at: string;
}

export interface AppendOptions {
  /** The stream's current version: 0 for a new stream. */
  expectedVersion: number;
  actor?: Actor;
  correlationId?: string;
}

export interface EventLog {
  append(stream: StreamRef, events: NewEvent[], options: AppendOptions): Promise<StoredEvent[]>;
  readStream(stream: StreamRef, options?: { fromVersion?: number; toVersion?: number }): Promise<StoredEvent[]>;
  /** Events after a global position, in order. */
  readAll(options?: { after?: number; limit?: number }): Promise<StoredEvent[]>;
  /** Events from the newest back, before a global position, of one type or one stream: for inspection, not projections. */
  readBack(options?: { before?: number; limit?: number; type?: string; stream?: StreamRef }): Promise<StoredEvent[]>;
}

/** The part of a caller an event keeps. */
export const actorOf = (actor: Actor): Actor => ({ id: actor.id, origin: actor.origin, ...(actor.token ? { token: actor.token } : {}) });

export const streamName = (stream: StreamRef): string => `${stream.type}/${stream.id}`;
