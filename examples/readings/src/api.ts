import { z } from "zod";
import type { Ports } from "@forecode/core";
import { defineApi, fn } from "@forecode/api";
import { readings } from "./application/readings.ts";

/** The service's API: one place, mapped to HTTP, MCP and the SDK by forecode. */
export function readingsApi(ports: Ports) {
  const app = readings(ports);
  return defineApi({
    readings: {
      create: fn({
        description: "Prepares a new reading for a gathering, with a title and a goal.",
        input: z.object({ title: z.string(), goal: z.string().default("") }),
        handle: async (input, { actor }) => ({ id: await app.create(input, actor!) }),
      }),
      get: fn({
        description: "A reading with its passages in order.",
        input: z.object({ id: z.string() }),
        handle: ({ id }) => app.get(id),
      }),
      mine: fn({
        description: "The readings the caller prepares, newest first.",
        input: z.object({}),
        handle: (_, { actor }) => app.mine(actor!),
      }),
      history: fn({
        description: "Every version of a reading, with who changed it, a person or an AI.",
        input: z.object({ id: z.string() }),
        handle: ({ id }) => app.history(id),
      }),
      addPassage: fn({
        description: "Adds a passage of a book by its address (e.g. essays/25/6b#3) at the end.",
        input: z.object({ id: z.string(), address: z.string(), note: z.string().default("") }),
        handle: ({ id, ...passage }, { actor }) => app.addPassage(id, passage, actor!),
      }),
      movePassage: fn({
        description: "Moves a passage to another position (0 is the first).",
        input: z.object({ id: z.string(), address: z.string(), to: z.number().int().min(0) }),
        handle: ({ id, address, to }, { actor }) => app.movePassage(id, address, to, actor!),
      }),
      removePassage: fn({
        description: "Removes a passage from the reading.",
        input: z.object({ id: z.string(), address: z.string() }),
        handle: ({ id, address }, { actor }) => app.removePassage(id, address, actor!),
      }),
    },
  });
}

export type ReadingsApi = ReturnType<typeof readingsApi>;
