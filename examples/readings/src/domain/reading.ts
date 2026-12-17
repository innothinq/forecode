import { RuleError, type Model } from "@forecode/core";

/** A reading for a gathering: a goal, and passages of the books in an order. */

export interface Passage {
  /** A book address, e.g. `essays/25/6b#3.2`. */
  address: string;
  note: string;
}

export interface Reading {
  title: string;
  goal: string;
  owner: string;
  passages: Passage[];
}

export type ReadingEvent =
  | { type: "reading.created"; payload: { title: string; goal: string; owner: string } }
  | { type: "reading.renamed"; payload: { title: string } }
  | { type: "passage.added"; payload: Passage }
  | { type: "passage.moved"; payload: { address: string; to: number } }
  | { type: "passage.removed"; payload: { address: string } };

export const readingModel: Model<Reading | undefined, ReadingEvent> = {
  stream: "reading",
  initial: undefined,
  evolve(state, event) {
    switch (event.type) {
      case "reading.created":
        return { ...event.payload, passages: [] };
      case "reading.renamed":
        return state && { ...state, title: event.payload.title };
      case "passage.added":
        return state && { ...state, passages: [...state.passages, event.payload] };
      case "passage.moved": {
        if (!state) return state;
        const passage = state.passages.find((p) => p.address === event.payload.address)!;
        const rest = state.passages.filter((p) => p.address !== event.payload.address);
        rest.splice(event.payload.to, 0, passage);
        return { ...state, passages: rest };
      }
      case "passage.removed":
        return state && { ...state, passages: state.passages.filter((p) => p.address !== event.payload.address) };
    }
  },
};

const ADDRESS = /^[a-z_]+(\/[a-z0-9-]+)*(@\d{4}\.\d{2}\.\d+)?(#\d+[a-z]*(-h\d+)?(\.\d+)?)?$/;

export const decide = {
  create(state: Reading | undefined, input: { title: string; goal: string; owner: string }): ReadingEvent[] {
    if (state) throw new RuleError("exists", "Diese Lesung gibt es schon.");
    if (!input.title.trim()) throw new RuleError("title_required", "Die Lesung braucht einen Titel.");
    return [{ type: "reading.created", payload: { ...input, title: input.title.trim() } }];
  },
  rename(state: Reading | undefined, title: string): ReadingEvent[] {
    if (!title.trim()) throw new RuleError("title_required", "Die Lesung braucht einen Titel.");
    return state?.title === title.trim() ? [] : [{ type: "reading.renamed", payload: { title: title.trim() } }];
  },
  add(state: Reading | undefined, passage: Passage): ReadingEvent[] {
    if (!ADDRESS.test(passage.address)) throw new RuleError("address", `„${passage.address}“ ist keine gültige Adresse.`);
    if (state?.passages.some((p) => p.address === passage.address)) throw new RuleError("duplicate", "Diese Stelle ist schon in der Lesung.");
    return [{ type: "passage.added", payload: passage }];
  },
  move(state: Reading | undefined, address: string, to: number): ReadingEvent[] {
    const passages = state?.passages ?? [];
    const from = passages.findIndex((p) => p.address === address);
    if (from < 0) throw new RuleError("unknown_passage", "Diese Stelle ist nicht in der Lesung.");
    if (to < 0 || to >= passages.length) throw new RuleError("position", "Diese Position gibt es nicht.");
    return from === to ? [] : [{ type: "passage.moved", payload: { address, to } }];
  },
  remove(state: Reading | undefined, address: string): ReadingEvent[] {
    if (!state?.passages.some((p) => p.address === address)) throw new RuleError("unknown_passage", "Diese Stelle ist nicht in der Lesung.");
    return [{ type: "passage.removed", payload: { address } }];
  },
};
