import { z } from "zod";
import { defineIdentity, type IdentityConfig } from "./config.ts";

/**
 * An identity run from its configuration alone (the image of `main.ts`): the platform gives it as JSON
 * in `FORECODE_IDENTITY`, in the shape `defineIdentity` takes, so a CLI identity's configuration is one
 * too. Its fixed apps may be none: the platform registers the apps it connects at runtime.
 */
const names = z.array(z.string().min(1));
const schema = z
  .object({
    issuer: z.string().url(),
    name: z.string().min(1),
    mailFrom: z.string().min(3),
    clients: z
      .array(z.object({ id: z.string().min(1), redirectUris: names.min(1), postLogoutRedirectUris: names.optional(), secret: z.string().min(1).optional() }).strict())
      .default([]),
    apps: z.record(z.string(), z.object({ roles: names, scopes: names.optional(), mcp: z.object({ url: z.string().url(), scopes: z.record(z.string(), z.string()).optional(), days: z.number().int().min(1).max(365).optional() }).strict().optional() }).strict()).optional(),
    tokenPrefix: z.string().regex(/^[a-z]{2,8}$/).optional(),
    admission: z.object({ allow: names.optional(), admins: names.min(1, "at least one admin") }).strict(),
    secrets: z.object({ signingKeys: z.string().min(1).optional(), cookieKeys: z.string().min(1).optional() }).strict().optional(),
    linkMinutes: z.number().int().positive().optional(),
    sessionDays: z.number().int().positive().optional(),
    language: z.enum(["en", "de"]).optional(),
    texts: z.record(z.string(), z.string()).optional(),
    production: z.boolean().optional(),
  })
  .strict();

export function identityConfigFrom(json: string | undefined): IdentityConfig {
  if (!json) throw new Error("FORECODE_IDENTITY is not set: the identity's configuration, as JSON");
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    throw new Error("FORECODE_IDENTITY is not JSON");
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) throw new Error(`FORECODE_IDENTITY: ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
  return defineIdentity(parsed.data as IdentityConfig);
}
