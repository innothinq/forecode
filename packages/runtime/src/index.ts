import { envSecrets, type Adapter, type Ports } from "@forecode/core";

/**
 * Picks the adapter for where the service runs; the service never knows which, and never names a
 * technology. `FORECODE_ADAPTER`:
 *
 * - `memory`: tests and the fastest local run; nothing to start, nothing kept.
 * - `local`: the cluster on a laptop: PostgreSQL in-process, folders for storage, mail and secrets
 *   (`FORECODE_DATA_DIR`, `.forecode/` by `forecode dev --persist`).
 * - `kubernetes`: the cluster: PostgreSQL, mail by `mail-url`, the platform's secrets.
 * - any other name `x`: the package `@forecode/x` (e.g. `aws`), which exports `createPorts`.
 */
export function adapterFromEnv(env: NodeJS.ProcessEnv = process.env): string {
  const value = env.FORECODE_ADAPTER ?? "memory";
  if (!/^[a-z][a-z0-9-]*$/.test(value)) throw new Error(`FORECODE_ADAPTER "${value}": the name of an adapter`);
  return value;
}

async function load(name: string): Promise<Adapter> {
  switch (name) {
    case "local":
      return import("@forecode/local");
    case "kubernetes":
      return import("@forecode/kubernetes");
    default:
      try {
        return (await import(`@forecode/${name}`)) as Adapter;
      } catch {
        throw new Error(`adapter "${name}": install @forecode/${name}`);
      }
  }
}

export async function createPorts(options: { adapter?: string; dataDir?: string | false } = {}): Promise<Ports> {
  const adapter = options.adapter ?? adapterFromEnv();
  if (adapter === "memory") {
    const [{ memoryPorts }, { OutboxMail }] = await Promise.all([import("@forecode/memory"), import("@forecode/local")]);
    // The fastest local run still prints its mail (a sign-in link is one click away).
    return { ...memoryPorts(), mail: new OutboxMail(), secrets: envSecrets() };
  }
  return (await load(adapter)).createPorts({ dataDir: options.dataDir });
}

/** Fresh ports for one test: in memory, or on the local adapter when `FORECODE_ADAPTER=local`; nothing on disk. */
export async function testPorts(): Promise<Ports> {
  const adapter = adapterFromEnv();
  if (adapter === "memory") return (await import("@forecode/memory")).memoryPorts();
  if (adapter === "local") return (await import("@forecode/local")).createPorts({ dataDir: false });
  throw new Error(`tests run on memory or local, not on ${adapter}`);
}

export * from "./read-models.ts";
export * from "./tokens.ts";
export * from "./runtime-api.ts";
