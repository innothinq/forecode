import type { ClientMetadata } from "oidc-provider";
import { defineCollection, NotFoundError, RuleError, type Actor, type Ports } from "@forecode/core";
import type { IdentityConfig } from "./config.ts";

/**
 * The apps that sign in: the configured ones, and those registered at runtime by an admin or by the
 * platform (forecode.dev, for the apps its leads connect). A registered app is a public OIDC client
 * (authorization code with PKCE) with its roles and the scopes of its personal tokens. Every change is
 * an event.
 */
export interface App {
  id: string;
  redirectUris: string[];
  postLogoutRedirectUris: string[];
  roles: string[];
  scopes: string[];
}

/** An app as listed: `fixed` when it is configured, and changed only with the configuration. */
export interface AppView extends App {
  fixed: boolean;
}

export const registeredApps = defineCollection<App & { createdAt: string }>({ name: "identity_app", key: "id" });

const ID = /^[a-z][a-z0-9-]{0,40}[a-z0-9]$/;
const NAME = /^[a-z][a-z0-9_-]{0,40}$/;

function address(uri: string): string {
  let url: URL;
  try {
    url = new URL(uri);
  } catch {
    throw new RuleError("invalid_redirect", `Keine gültige Adresse: ${uri}`);
  }
  const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
  if (!(url.protocol === "https:" || (local && url.protocol === "http:")) || url.hash) throw new RuleError("invalid_redirect", `Keine gültige Adresse: ${uri}`);
  return url.href;
}

export function identityApps(ports: Ports, config: IdentityConfig) {
  const stored = ports.store.collection(registeredApps);
  const configured = (): AppView[] => {
    const ids = [...new Set([...config.clients.map((c) => c.id), ...Object.keys(config.apps ?? {})])];
    return ids.map((id) => {
      const client = config.clients.find((c) => c.id === id);
      return {
        id,
        redirectUris: client?.redirectUris ?? [],
        postLogoutRedirectUris: client?.postLogoutRedirectUris ?? [],
        roles: config.apps?.[id]?.roles ?? [],
        scopes: config.apps?.[id]?.scopes ?? [],
        fixed: true,
      };
    });
  };
  const isConfigured = (id: string) => configured().some((a) => a.id === id);
  const record = (id: string, type: string, payload: unknown, actor?: Actor) =>
    ports.log.readStream({ type: "app", id }).then((events) => ports.log.append({ type: "app", id }, [{ type, payload }], { expectedVersion: events.length, actor }));

  async function registered(): Promise<AppView[]> {
    const out: AppView[] = [];
    let after: string | undefined;
    do {
      const page = await stored.scan({ after, limit: 100 });
      for (const { value } of page.items) out.push({ id: value.id, redirectUris: value.redirectUris, postLogoutRedirectUris: value.postLogoutRedirectUris, roles: value.roles, scopes: value.scopes, fixed: false });
      after = page.next;
    } while (after);
    return out;
  }

  return {
    /** The configured apps first, then the registered ones, each by ID. */
    async list(): Promise<AppView[]> {
      const byId = (a: AppView, b: AppView) => a.id.localeCompare(b.id);
      return [...configured().sort(byId), ...(await registered()).sort(byId)];
    },

    async get(id: string): Promise<AppView | undefined> {
      const found = configured().find((a) => a.id === id);
      if (found) return found;
      const item = (await stored.get({ id }))?.value;
      return item && { id: item.id, redirectUris: item.redirectUris, postLogoutRedirectUris: item.postLogoutRedirectUris, roles: item.roles, scopes: item.scopes, fixed: false };
    },

    /** Registers an app, or changes a registered one; its people keep their roles that it still has. */
    async register(input: { id: string; redirectUris: string[]; postLogoutRedirectUris?: string[]; roles: string[]; scopes?: string[] }, actor?: Actor): Promise<AppView> {
      if (!ID.test(input.id)) throw new RuleError("invalid_app", `Kein gültiger Name für eine App: ${input.id}`);
      if (isConfigured(input.id)) throw new RuleError("app_configured", `Die App „${input.id}“ ist konfiguriert und wird mit der Konfiguration geändert.`);
      if (input.redirectUris.length === 0) throw new RuleError("invalid_redirect", "Mindestens eine Adresse für die Rückkehr nach der Anmeldung.");
      const names = [...input.roles, ...(input.scopes ?? [])];
      const bad = names.find((n) => !NAME.test(n));
      if (bad !== undefined) throw new RuleError("invalid_role", `Kein gültiger Name für eine Rolle oder einen Scope: ${bad}`);
      const app: App = {
        id: input.id,
        redirectUris: [...new Set(input.redirectUris.map(address))],
        postLogoutRedirectUris: [...new Set((input.postLogoutRedirectUris ?? []).map(address))],
        roles: [...new Set(input.roles)],
        scopes: [...new Set(input.scopes ?? [])],
      };
      const current = await stored.get({ id: app.id });
      await stored.put({ ...app, createdAt: current?.value.createdAt ?? ports.clock.now().toISOString() }, { expectedVersion: current?.version ?? 0 });
      await record(app.id, current ? "app.changed" : "app.registered", app, actor);
      return { ...app, fixed: false };
    },

    /** Removes a registered app: it can no longer sign in; its people keep their roles until changed. */
    async remove(id: string, actor?: Actor): Promise<void> {
      if (isConfigured(id)) throw new RuleError("app_configured", `Die App „${id}“ ist konfiguriert und wird mit der Konfiguration geändert.`);
      if (!(await stored.get({ id }))) throw new NotFoundError(`app ${id} is not registered`);
      await stored.delete({ id });
      await record(id, "app.removed", {}, actor);
    },

    /** The OIDC client of a registered app, for the provider's adapter. */
    async client(id: string): Promise<ClientMetadata | undefined> {
      const app = (await stored.get({ id }))?.value;
      if (!app) return undefined;
      return {
        client_id: app.id,
        token_endpoint_auth_method: "none",
        redirect_uris: app.redirectUris,
        post_logout_redirect_uris: app.postLogoutRedirectUris,
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
      };
    },
  };
}

export type Apps = ReturnType<typeof identityApps>;
