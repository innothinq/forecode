import { randomBytes } from "node:crypto";
import type { ClientMetadata } from "oidc-provider";
import { defineCollection, RuleError, type Ports } from "@forecode/core";
import type { IdentityConfig } from "./config.ts";

/**
 * AI agents that connect to an app's MCP address by OAuth, with nothing but its link: they register
 * themselves (RFC 7591), and a person signs in and agrees. Anyone can register, so an agent is never
 * treated as an app: it always asks, and its tokens are for the MCP address only.
 */
export interface Agent {
  id: string;
  name: string;
  redirectUris: string[];
  /** `new` until a person agreed once; those are deleted after a day. */
  state: "new" | "used";
  createdAt: string;
}

export const agents = defineCollection<Agent>({ name: "identity_agent", key: "id", indexes: { state: { order: "createdAt" } } });

/** Starts the client ID of an agent. An app's ID has no underscore, so neither passes for the other. */
const PREFIX = "agent_";
export const isAgent = (clientId: string | undefined) => clientId?.startsWith(PREFIX) ?? false;

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);
const PER_HOUR = 300;

function redirect(value: unknown): string {
  const url = typeof value === "string" ? URL.parse(value) : null;
  const ok = url && !url.hash && !url.username && !url.password && (LOOPBACK.has(url.hostname) ? url.protocol === "http:" : url.protocol === "https:");
  if (!ok) throw new RuleError("invalid_redirect_uri", "redirect_uris: https addresses, or http on this computer");
  return value as string;
}

export function identityAgents(ports: Ports, config: IdentityConfig) {
  const stored = ports.store.collection(agents);
  let recent: number[] = [];

  return {
    /** The app with this MCP address, or the only one there is when none is named. */
    app(address?: string): { id: string; url: string; scopes: string[] } | undefined {
      const all = Object.entries(config.apps ?? {}).flatMap(([id, app]) => (app.mcp ? [{ id, url: app.mcp.url, scopes: app.scopes ?? [] }] : []));
      return address === undefined ? (all.length === 1 ? all[0] : undefined) : all.find((a) => a.url === address);
    },

    /** Registers an agent from its own description; it says nothing about who it is. */
    async register(input: unknown): Promise<Agent> {
      const { client_name: name, redirect_uris: uris } = (typeof input === "object" && input ? input : {}) as Record<string, unknown>;
      if (!Array.isArray(uris) || uris.length === 0 || uris.length > 10) throw new RuleError("invalid_redirect_uri", "redirect_uris: one to ten addresses");
      const now = ports.clock.now();
      recent = recent.filter((at) => now.getTime() - at < 3_600_000);
      if (recent.length >= PER_HOUR) throw new RuleError("too_many", "too many registrations, try again later");
      recent.push(now.getTime());
      const yesterday = new Date(now.getTime() - 86_400_000).toISOString();
      for (const { value } of (await stored.find({ state: "new" }, { limit: 20 })).items) if (value.createdAt < yesterday) await stored.delete({ id: value.id });
      const agent: Agent = {
        id: PREFIX + randomBytes(18).toString("base64url"),
        name: (typeof name === "string" ? name.replace(/[\p{C}\s]+/gu, " ").trim().slice(0, 60) : "") || "AI agent",
        redirectUris: [...new Set(uris.map(redirect))],
        state: "new",
        createdAt: now.toISOString(),
      };
      await stored.put(agent, { expectedVersion: 0 });
      return agent;
    },

    get: async (id: string) => (await stored.get({ id }))?.value,

    async used(id: string): Promise<void> {
      const found = await stored.get({ id });
      if (found?.value.state === "new") await stored.put({ ...found.value, state: "used" }, { expectedVersion: found.version });
    },

    /** The OIDC client of an agent, for the provider's adapter. */
    async client(id: string): Promise<ClientMetadata | undefined> {
      const agent = await this.get(id);
      if (!agent) return undefined;
      const local = agent.redirectUris.some((uri) => LOOPBACK.has(new URL(uri).hostname));
      return {
        client_id: agent.id,
        client_name: agent.name,
        // Native: any port on this computer, as a program gets a free one each time.
        application_type: local ? "native" : "web",
        token_endpoint_auth_method: "none",
        redirect_uris: agent.redirectUris,
        // Never `openid`: its tokens say nothing about the person and open no other door.
        scope: "offline_access",
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
      };
    },
  };
}

export type Agents = ReturnType<typeof identityAgents>;
