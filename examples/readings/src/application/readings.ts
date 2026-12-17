import {
  defineCollection,
  defineProjection,
  execute,
  ForbiddenError,
  load,
  NotFoundError,
  Projector,
  type Actor,
  type Ports,
  type StoredEvent,
} from "@forecode/core";
import { decide, readingModel, type Passage, type Reading } from "../domain/reading.ts";

/** The read model: one item per reading, and an index per owner, newest first. */
export interface ReadingView extends Reading {
  id: string;
  createdAt: string;
  updatedAt: string;
  version: number;
}

export const readingViews = defineCollection<ReadingView>({
  name: "reading_view",
  key: (r) => ({ pk: `reading#${r.id}` }),
  indexes: { byOwner: (r) => ({ pk: `owner#${r.owner}`, sk: r.createdAt }) },
});

export const readingProjection = defineProjection({
  name: "reading_view",
  handlers: Object.fromEntries(
    ["reading.created", "reading.renamed", "passage.added", "passage.moved", "passage.removed"].map((type) => [
      type,
      async (event: StoredEvent, store) => {
        const views = store.collection(readingViews);
        const before = (await views.get({ pk: `reading#${event.stream.id}` }))?.value;
        // Projections are idempotent: an event already applied changes nothing.
        if (before && before.version >= event.version) return;
        const state = readingModel.evolve(before, event as never)!;
        await views.put({
          ...state,
          id: event.stream.id,
          createdAt: before?.createdAt ?? event.at,
          updatedAt: event.at,
          version: event.version,
        });
      },
    ]),
  ),
});

/** The use cases of the service. Each takes the ports it is composed with, nothing global. */
export function readings(ports: Ports) {
  const projector = new Projector(ports.log, ports.store, [readingProjection]);
  const owned = async (id: string, actor: Actor) => {
    const { state } = await load(ports.log, readingModel, id);
    if (!state) throw new NotFoundError("Diese Lesung gibt es nicht.");
    if (state.owner !== actor.id) throw new ForbiddenError("Nur wer die Lesung vorbereitet, kann sie ändern.");
  };
  const run = async (id: string, actor: Actor, fn: (s: Reading | undefined) => ReturnType<typeof decide.add>) => {
    await owned(id, actor);
    await execute(ports.log, readingModel, id, fn, { actor });
    await projector.catchUp();
  };

  return {
    async create(input: { title: string; goal: string }, actor: Actor): Promise<string> {
      const id = ports.ids.next();
      await execute(ports.log, readingModel, id, (s) => decide.create(s, { ...input, owner: actor.id }), { actor, mustExist: false });
      await projector.catchUp();
      return id;
    },
    rename: (id: string, title: string, actor: Actor) => run(id, actor, (s) => decide.rename(s, title)),
    addPassage: (id: string, passage: Passage, actor: Actor) => run(id, actor, (s) => decide.add(s, passage)),
    movePassage: (id: string, address: string, to: number, actor: Actor) => run(id, actor, (s) => decide.move(s, address, to)),
    removePassage: (id: string, address: string, actor: Actor) => run(id, actor, (s) => decide.remove(s, address)),

    async get(id: string): Promise<ReadingView> {
      const view = await ports.store.collection(readingViews).get({ pk: `reading#${id}` });
      if (!view) throw new NotFoundError("Diese Lesung gibt es nicht.");
      return view.value;
    },
    async mine(actor: Actor): Promise<ReadingView[]> {
      const page = await ports.store.collection(readingViews).query({ index: "byOwner", pk: `owner#${actor.id}`, order: "desc" });
      return page.items.map((i) => i.value);
    },
    /** Every version of the reading, with who changed it and whether a person or an AI. */
    async history(id: string) {
      const events = await ports.log.readStream({ type: readingModel.stream, id });
      let state: Reading | undefined;
      return events.map((event) => {
        state = readingModel.evolve(state, event as never);
        return { version: event.version, at: event.at, type: event.type, actor: event.actor, state: structuredClone(state) };
      });
    },
    rebuild: () => projector.rebuild(readingProjection.name),
  };
}
