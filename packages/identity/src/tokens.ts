import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { defineCollection, ForbiddenError, NotFoundError, RuleError, type Actor, type Caller, type Ports } from "@forecode/core";
import { storeAdapter } from "./adapter.ts";
import type { IdentityConfig } from "./config.ts";
import type { People } from "./people.ts";

/**
 * Personal tokens: a person makes one for one app and some scopes, for their AI. It is
 * shown once, stored hashed, expires, and is revoked one by one. `<prefix>_<id>_<secret>`.
 * An agent connected by OAuth is listed with them and ends the same way; it has no secret here.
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
  /** Connected by OAuth: the client ID of the agent. */
  agent?: string;
}

/** An access token the identity issued, as far as it concerns an app. */
export interface IssuedToken {
  grantId: string;
  audience: string;
  scopes: string[];
}

interface StoredToken extends TokenInfo {
  /** Empty for a connection: no personal token matches it. */
  hash: string;
}

const tokens = defineCollection<StoredToken>({
  name: "identity_token",
  key: "id",
  indexes: { personId: { order: "createdAt" } },
});

const sha = (s: string) => createHash("sha256").update(s).digest();
const info = ({ hash: _hash, ...rest }: StoredToken): TokenInfo => rest;

export function identityTokens(ports: Ports, config: IdentityConfig, people: People, issued?: (token: string) => Promise<IssuedToken | undefined>) {
  const store = ports.store.collection(tokens);
  const prefix = config.tokenPrefix ?? "fc";
  const now = () => ports.clock.now().toISOString();
  const Grants = storeAdapter(ports.store, ports.clock);

  async function callerFor(found: StoredToken | undefined, app: string, scopes = found?.scopes): Promise<Caller | undefined> {
    if (!found || found.app !== app || found.revokedAt || found.expiresAt <= now()) return undefined;
    const person = await people.byId(found.personId);
    if (person?.status !== "admitted") return undefined;
    return { id: person.id, origin: "ai", token: found.id, email: person.email, roles: person.roles[app] ?? [], scopes: scopes ?? [] };
  }

  return {
    prefix,

    async create(actor: Actor, input: { app: string; scopes: string[]; name: string; days?: number }) {
      const person = await people.byId(actor.id);
      if (person?.status !== "admitted") throw new ForbiddenError("Only admitted people can create tokens.");
      const app = config.apps?.[input.app];
      if (!app) throw new RuleError("unknown_app", `The app "${input.app}" is not configured.`);
      const unknown = input.scopes.filter((s) => !(app.scopes ?? []).includes(s));
      if (unknown.length) throw new RuleError("unknown_scope", `Unknown scopes for ${input.app}: ${unknown.join(", ")}`);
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

    /** A person agreed that an agent acts for them: noted under the ID of the grant. */
    async connected(actor: Actor, input: { grantId: string; app: string; scopes: string[]; name: string; agent: string; expiresAt: Date }): Promise<void> {
      const { grantId: id, expiresAt, ...rest } = input;
      const token: StoredToken = { id, hash: "", personId: actor.id, ...rest, createdAt: now(), expiresAt: expiresAt.toISOString() };
      await store.put(token, { expectedVersion: 0 });
      await ports.log.append({ type: "token", id }, [{ type: "token.created", payload: info(token) }], { expectedVersion: 0, actor });
    },

    async mine(actor: Actor): Promise<TokenInfo[]> {
      return (await store.find({ personId: actor.id }, { order: "desc" })).items.map((i) => info(i.value));
    },

    async revoke(actor: Actor, id: string, asAdmin = false): Promise<void> {
      const found = await store.get({ id });
      if (!found) throw new NotFoundError("There is no such token.");
      if (found.value.personId !== actor.id && !asAdmin) throw new ForbiddenError("Only your own token can be revoked.");
      if (found.value.revokedAt) return;
      await store.put({ ...found.value, revokedAt: now() }, { expectedVersion: found.version });
      if (found.value.agent) {
        // Without the grant its refresh tokens are refused, so the agent learns that it has to ask again.
        await new Grants("Grant").destroy(id);
      }
      const events = await ports.log.readStream({ type: "token", id });
      await ports.log.append({ type: "token", id }, [{ type: "token.revoked", payload: { id } }], { expectedVersion: events.length, actor });
    },

    /** The caller a personal token or a connected agent's access token stands for in an app, or undefined: unknown, wrong app, expired, revoked, person no longer admitted. */
    async introspect(token: string, app: string): Promise<Caller | undefined> {
      const match = new RegExp(`^${prefix}_([A-Za-z0-9_-]{12})_([A-Za-z0-9_-]{43})$`).exec(token);
      if (!match) {
        const access = config.apps?.[app]?.mcp && (await issued?.(token));
        if (!access || access.audience !== config.apps![app]!.mcp!.url) return undefined;
        const found = (await store.get({ id: access.grantId }))?.value;
        return callerFor(found, app, found?.scopes.filter((s) => access.scopes.includes(s)));
      }
      const found = (await store.get({ id: match[1] }))?.value;
      if (!found?.hash || !timingSafeEqual(Buffer.from(found.hash, "hex"), sha(match[2]!))) return undefined;
      return callerFor(found, app);
    },
  };
}

export type Tokens = ReturnType<typeof identityTokens>;
