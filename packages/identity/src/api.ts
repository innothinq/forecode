import { z } from "zod";
import { ForbiddenError, type Caller } from "@forecode/core";
import { defineApi, fn, type Context } from "@forecode/api";
import type { Apps } from "./apps.ts";
import type { IdentityConfig } from "./config.ts";
import type { People } from "./people.ts";
import type { Tokens } from "./tokens.ts";

/** What the admin views, the token page and the apps call; mapped to HTTP, MCP and the SDK by forecode. */
export function identityApi(config: IdentityConfig, people: People, tokens: Tokens, apps: Apps) {
  /** Admins manage; so does the platform through the runtime API, which checked who may (an app's leads). */
  const admin = async ({ actor, platform }: Context) => {
    const caller = actor as Caller | undefined;
    if (caller && platform) return caller;
    const person = caller && (await people.byId(caller.id));
    if (!person || !config.admission.admins.includes(person.email)) throw new ForbiddenError("Only for admins.");
    return caller!;
  };
  return defineApi({
    people: {
      list: fn({
        description: "People by status: requests to admit, admitted, declined.",
        input: z.object({ status: z.enum(["requested", "admitted", "declined"]).default("requested") }),
        handle: async ({ status }, context) => (await admin(context), people.list(status)),
      }),
      admit: fn({
        description: "Admits a request, or invites an address directly.",
        input: z.object({ email: z.string() }),
        handle: async ({ email }, context) => people.admit(email, await admin(context)),
      }),
      decline: fn({
        description: "Declines a request; the address gets no sign-in link.",
        input: z.object({ email: z.string() }),
        handle: async ({ email }, context) => people.decline(email, await admin(context)),
      }),
      grant: fn({
        description: "Sets the roles of a person in an app (an empty list removes them).",
        input: z.object({ email: z.string(), app: z.string(), roles: z.array(z.string()) }),
        handle: async ({ email, app, roles }, context) => people.grant(email, app, roles, await admin(context)),
      }),
      erase: fn({
        description: "Erases a person with their address and sign-in links; the history keeps their random ID only. It cannot be undone.",
        input: z.object({ email: z.string() }),
        handle: async ({ email }, context) => ({ erased: await people.erase(email, await admin(context)) }),
      }),
      ofApp: fn({
        description: "The admitted people with roles in an app, by address, with when they first signed in to it.",
        input: z.object({ app: z.string() }),
        handle: async ({ app }, context) => (await admin(context), people.ofApp(app)),
      }),
      access: fn({
        description: "Gives someone access to an app with these roles, admitting the address if needed; no roles take the access to the app.",
        input: z.object({ email: z.string(), app: z.string(), roles: z.array(z.string()) }),
        handle: async ({ email, app, roles }, context) => people.access(email, app, roles, await admin(context)),
      }),
    },
    apps: {
      list: fn({
        description: "The apps that sign in: the configured ones (fixed) and the registered ones, with their addresses, roles and scopes.",
        input: z.object({}),
        handle: async (_, context) => (await admin(context), apps.list()),
      }),
      register: fn({
        description: "Registers an app that signs in (a public client with PKCE), or changes a registered one: where it returns after signing in and out, its roles and scopes.",
        input: z.object({
          id: z.string(),
          redirectUris: z.array(z.string()).min(1),
          postLogoutRedirectUris: z.array(z.string()).default([]),
          roles: z.array(z.string()),
          scopes: z.array(z.string()).default([]),
        }),
        handle: async (input, context) => apps.register(input, await admin(context)),
      }),
      remove: fn({
        description: "Removes a registered app: it can no longer sign in.",
        input: z.object({ id: z.string() }),
        handle: async ({ id }, context) => apps.remove(id, await admin(context)),
      }),
    },
    tokens: {
      create: fn({
        description: "Makes a personal token for one app and scopes, for the caller's AI; the token is shown only now.",
        input: z.object({ app: z.string(), scopes: z.array(z.string()), name: z.string().default(""), days: z.number().int().min(1).max(365).optional() }),
        handle: (input, { actor }) => tokens.create(actor!, input),
      }),
      mine: fn({
        description: "The caller's personal tokens, without their secrets, and the agents connected by OAuth (`agent`).",
        input: z.object({}),
        handle: (_, { actor }) => tokens.mine(actor!),
      }),
      revoke: fn({
        description: "Revokes a personal token, or ends the connection of an agent, at once.",
        input: z.object({ id: z.string() }),
        handle: async ({ id }, { actor }) => {
          const person = await people.byId(actor!.id);
          return tokens.revoke(actor!, id, !!person && config.admission.admins.includes(person.email));
        },
      }),
      introspect: fn({
        description: "For apps: the caller a personal token, or the access token of a connected agent, stands for in an app, or null.",
        input: z.object({ token: z.string(), app: z.string() }),
        public: true,
        handle: async ({ token, app }) => ({ caller: (await tokens.introspect(token, app)) ?? null }),
      }),
    },
  });
}
