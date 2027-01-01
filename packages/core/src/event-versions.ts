import type { AppendOptions, EventLog, NewEvent, StoredEvent, StreamRef } from "./event-log.ts";

/** Turns the payload of the version before into this one. `event` is the stored event, for its date or stream. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- a payload of an earlier version
export type Upcast = (payload: any, event: StoredEvent) => unknown;

/**
 * The versions of each event type after the first: `{ "reading.created": { 2: (p) => ({ ...p, lang: "de" }) } }`.
 * Each step makes its version out of the one before, so an event of version 1 passes all of them.
 */
export type EventVersions = Record<string, Record<number, Upcast>>;

/**
 * An event log whose events always have the newest form. Events are stored as they happened and never
 * changed; what is read is turned into the newest version on the way, for aggregates and projections alike,
 * so the domain knows one form only. What is appended carries the newest version.
 *
 * An event of a version this service does not know (written by a newer release, before going back to this
 * one) is refused, not guessed at.
 */
export function versionedLog(log: EventLog, versions: EventVersions): EventLog {
  const newest = new Map<string, number>();
  for (const [type, steps] of Object.entries(versions)) {
    const numbers = Object.keys(steps).map(Number).sort((a, b) => a - b);
    numbers.forEach((n, i) => {
      if (n !== i + 2) throw new Error(`event ${type}: versions 2, 3, 4 … in order, version 1 is the first form`);
    });
    newest.set(type, numbers.length + 1);
  }
  const newestOf = (type: string) => newest.get(type) ?? 1;

  const upcast = (event: StoredEvent): StoredEvent => {
    const to = newestOf(event.type);
    if (event.schemaVersion > to) {
      throw new Error(`event ${event.type} at ${event.position} has version ${event.schemaVersion}; this service knows up to ${to}`);
    }
    if (event.schemaVersion === to) return event;
    let payload: unknown = event.payload;
    for (let v = event.schemaVersion + 1; v <= to; v++) payload = versions[event.type]![v]!(payload, event);
    return { ...event, payload, schemaVersion: to };
  };

  return {
    append: async (stream: StreamRef, events: NewEvent[], options: AppendOptions) => {
      for (const e of events) {
        if (e.schemaVersion !== undefined && e.schemaVersion !== newestOf(e.type)) {
          throw new Error(`event ${e.type}: version ${e.schemaVersion} is not the newest (${newestOf(e.type)})`);
        }
      }
      return log.append(stream, events.map((e) => ({ ...e, schemaVersion: newestOf(e.type) })), options);
    },
    readStream: async (stream, options) => (await log.readStream(stream, options)).map(upcast),
    readAll: async (options) => (await log.readAll(options)).map(upcast),
    readBack: async (options) => (await log.readBack(options)).map(upcast),
  };
}
