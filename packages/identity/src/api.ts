import { z } from "zod";
import { ForbiddenError, type Caller } from "@forecode/core";
import { defineApi, fn } from "@forecode/api";
import type { IdentityConfig } from "./config.ts";
import type { People } from "./people.ts";
import type { Tokens } from "./tokens.ts";

/** What the admin views, the token page and the apps call; mapped to HTTP, MCP and the SDK by forecode. */
export function identityApi(config: IdentityConfig, people: People, tokens: Tokens) {
  const admin = async (caller: Caller | undefined) => {
    const person = caller && (await people.byId(caller.id));
    if (!person || !config.admission.admins.includes(person.email)) throw new ForbiddenError("Nur für Admins.");
    return caller!;
  };
  return defineApi({
    people: {
      list: fn({
        description: "People by status: requests to admit, admitted, declined.",
        input: z.object({ status: z.enum(["requested", "admitted", "declined"]).default("requested") }),
        handle: async ({ status }, { actor }) => (await admin(actor as Caller), people.list(status)),
      }),
      admit: fn({
        description: "Admits a request, or invites an address directly.",
        input: z.object({ email: z.string() }),
        handle: async ({ email }, { actor }) => people.admit(email, await admin(actor as Caller)),
      }),
      decline: fn({
        description: "Declines a request; the address gets no sign-in link.",
        input: z.object({ email: z.string() }),
        handle: async ({ email }, { actor }) => people.decline(email, await admin(actor as Caller)),
      }),
      grant: fn({
        description: "Sets the roles of a person in an app (an empty list removes them).",
        input: z.object({ email: z.string(), app: z.string(), roles: z.array(z.string()) }),
        handle: async ({ email, app, roles }, { actor }) => people.grant(email, app, roles, await admin(actor as Caller)),
      }),
    },
    tokens: {
      create: fn({
        description: "Makes a personal token for one app and scopes, for the caller's AI; the token is shown only now.",
        input: z.object({ app: z.string(), scopes: z.array(z.string()), name: z.string().default(""), days: z.number().int().min(1).max(365).optional() }),
        handle: (input, { actor }) => tokens.create(actor!, input),
      }),
      mine: fn({
        description: "The caller's personal tokens, without their secrets.",
        input: z.object({}),
        handle: (_, { actor }) => tokens.mine(actor!),
      }),
      revoke: fn({
        description: "Revokes a personal token at once.",
        input: z.object({ id: z.string() }),
        handle: async ({ id }, { actor }) => {
          const person = await people.byId(actor!.id);
          return tokens.revoke(actor!, id, !!person && config.admission.admins.includes(person.email));
        },
      }),
      introspect: fn({
        description: "For apps: the caller a personal token stands for in an app, or null.",
        input: z.object({ token: z.string(), app: z.string() }),
        public: true,
        handle: async ({ token, app }) => ({ caller: (await tokens.introspect(token, app)) ?? null }),
      }),
    },
  });
}
