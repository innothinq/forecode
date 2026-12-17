import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { defineCollection, ForbiddenError, NotFoundError, RuleError, type Actor, type Caller, type Ports } from "@forecode/core";
import type { IdentityConfig } from "./config.ts";
import type { People } from "./people.ts";

/**
 * Personal tokens: a person makes one for one app and some scopes, for their AI. It is
 * shown once, stored hashed, expires, and is revoked one by one. `<prefix>_<id>_<secret>`.
 */

export interface TokenInfo {
  id: string;
  personId: string;
  app: string;
  scopes: string[];
  name: string;
  createdAt: string;
  expiresAt: string;
  revokedAt?: string;
}

interface StoredToken extends TokenInfo {
  hash: string;
}

const tokens = defineCollection<StoredToken>({
  name: "identity_token",
  key: (t) => ({ pk: `token#${t.id}` }),
  indexes: { byPerson: (t) => ({ pk: `person#${t.personId}`, sk: t.createdAt }) },
});

const sha = (s: string) => createHash("sha256").update(s).digest();
const info = ({ hash: _hash, ...rest }: StoredToken): TokenInfo => rest;

export function identityTokens(ports: Ports, config: IdentityConfig, people: People) {
  const store = ports.store.collection(tokens);
  const prefix = config.tokenPrefix ?? "fc";
  const now = () => ports.clock.now().toISOString();

  return {
    prefix,

    async create(actor: Actor, input: { app: string; scopes: string[]; name: string; days?: number }) {
      const person = await people.byId(actor.id);
      if (person?.status !== "admitted") throw new ForbiddenError("Nur zugelassene Personen können Tokens erstellen.");
      const app = config.apps?.[input.app];
      if (!app) throw new RuleError("unknown_app", `Die App „${input.app}“ ist nicht konfiguriert.`);
      const unknown = input.scopes.filter((s) => !(app.scopes ?? []).includes(s));
      if (unknown.length) throw new RuleError("unknown_scope", `Unbekannte Scopes für ${input.app}: ${unknown.join(", ")}`);
      const days = Math.min(input.days ?? 90, 365);
      const id = randomBytes(9).toString("base64url");
      const secret = randomBytes(32).toString("base64url");
      const token: StoredToken = {
        id,
        hash: sha(secret).toString("hex"),
        personId: person.id,
        app: input.app,
        scopes: input.scopes,
        name: input.name.trim() || input.app,
        createdAt: now(),
        expiresAt: new Date(ports.clock.now().getTime() + days * 86_400_000).toISOString(),
      };
      await store.put(token, { expectedVersion: 0 });
      await ports.log.append({ type: "token", id }, [{ type: "token.created", payload: info(token) }], { expectedVersion: 0, actor });
      return { id, token: `${prefix}_${id}_${secret}`, expiresAt: token.expiresAt };
    },

    async mine(actor: Actor): Promise<TokenInfo[]> {
      return (await store.query({ index: "byPerson", pk: `person#${actor.id}`, order: "desc" })).items.map((i) => info(i.value));
    },

    async revoke(actor: Actor, id: string, asAdmin = false): Promise<void> {
      const found = await store.get({ pk: `token#${id}` });
      if (!found) throw new NotFoundError("Dieses Token gibt es nicht.");
      if (found.value.personId !== actor.id && !asAdmin) throw new ForbiddenError("Nur das eigene Token kann widerrufen werden.");
      if (found.value.revokedAt) return;
      await store.put({ ...found.value, revokedAt: now() }, { expectedVersion: found.version });
      const events = await ports.log.readStream({ type: "token", id });
      await ports.log.append({ type: "token", id }, [{ type: "token.revoked", payload: { id } }], { expectedVersion: events.length, actor });
    },

    /** The caller of a personal token in an app, or undefined: unknown, wrong app, expired, revoked, person no longer admitted. */
    async introspect(token: string, app: string): Promise<Caller | undefined> {
      const match = new RegExp(`^${prefix}_([A-Za-z0-9_-]{12})_([A-Za-z0-9_-]{43})$`).exec(token);
      if (!match) return undefined;
      const found = (await store.get({ pk: `token#${match[1]}` }))?.value;
      if (!found || !timingSafeEqual(Buffer.from(found.hash, "hex"), sha(match[2]!))) return undefined;
      if (found.app !== app || found.revokedAt || found.expiresAt <= now()) return undefined;
      const person = await people.byId(found.personId);
      if (person?.status !== "admitted") return undefined;
      return { id: person.id, origin: "ai", token: found.id, email: person.email, roles: person.roles[app] ?? [], scopes: found.scopes };
    },
  };
}

export type Tokens = ReturnType<typeof identityTokens>;
