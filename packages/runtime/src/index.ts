import { randomIds, systemClock, type Ports } from "@forecode/core";
import { MemoryBus, MemoryEventLog, MemoryMail, MemoryStorage, MemoryStore, memoryPorts } from "@forecode/memory";
import { fromPglite, fromPostgresJs, migrate, PostgresEventLog, PostgresStore, type SqlClient } from "@forecode/postgres";

/**
 * Picks the adapters for where the service runs. The service never knows which:
 *
 * - `memory`: tests and the fastest local run; nothing to start, nothing kept.
 * - `pglite`: PostgreSQL in-process; kept in `FORECODE_DATA_DIR` (or in memory for tests).
 * - `postgres`: the cluster; `DATABASE_URL`.
 */
export type Adapter = "memory" | "pglite" | "postgres";

export interface RuntimeOptions {
  adapter?: Adapter;
  dataDir?: string;
  databaseUrl?: string;
}

export function adapterFromEnv(env: NodeJS.ProcessEnv = process.env): Adapter {
  const value = env.FORECODE_ADAPTER ?? (env.DATABASE_URL ? "postgres" : "memory");
  if (value !== "memory" && value !== "pglite" && value !== "postgres") {
    throw new Error(`FORECODE_ADAPTER must be memory, pglite or postgres, not "${value}"`);
  }
  return value;
}

export async function createPorts(options: RuntimeOptions = {}): Promise<Ports> {
  const adapter = options.adapter ?? adapterFromEnv();
  if (adapter === "memory") return memoryPorts();

  let sql: SqlClient;
  let close: () => Promise<void>;
  if (adapter === "pglite") {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite(options.dataDir ?? process.env.FORECODE_DATA_DIR);
    sql = fromPglite(db);
    close = () => db.close();
  } else {
    const url = options.databaseUrl ?? process.env.DATABASE_URL;
    if (!url) throw new Error("DATABASE_URL is not set");
    const { default: postgres } = await import("postgres");
    const client = postgres(url, { max: 10 });
    sql = fromPostgresJs(client as never);
    close = () => client.end();
  }
  await migrate(sql);
  return {
    store: new PostgresStore(sql),
    log: new PostgresEventLog(sql),
    // NATS, S3 and SMTP adapters follow; until then these stay in memory.
    bus: new MemoryBus(),
    storage: new MemoryStorage(),
    mail: new MemoryMail(),
    clock: systemClock,
    ids: randomIds,
    close,
  };
}

/** Fresh ports for one test: in memory, or PGlite when `FORECODE_ADAPTER=pglite`. */
export async function testPorts(): Promise<Ports> {
  const adapter = adapterFromEnv();
  if (adapter === "postgres") throw new Error("tests run on memory or pglite, not on a shared database");
  return adapter === "memory"
    ? { ...memoryPorts(), store: new MemoryStore(), log: new MemoryEventLog() }
    : createPorts({ adapter: "pglite", dataDir: "memory://" });
}
