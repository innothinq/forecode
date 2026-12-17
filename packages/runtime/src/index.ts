import { join } from "node:path";
import { randomIds, systemClock, type Mail, type ObjectStorage, type Ports } from "@forecode/core";
import { FileStorage, OutboxMail } from "@forecode/local";
import { MemoryBus, MemoryEventLog, MemoryMail, MemoryStorage, MemoryStore, memoryPorts } from "@forecode/memory";
import { fromPglite, fromPostgresJs, migrate, PostgresEventLog, PostgresStore, type SqlClient } from "@forecode/postgres";

/**
 * Picks the adapters for where the service runs. The service never knows which:
 *
 * - `memory`: tests and the fastest local run; nothing to start, nothing kept.
 * - `pglite`: PostgreSQL in-process. With a data folder (`FORECODE_DATA_DIR`) the database, the
 *   stored objects and the sent mail are kept there (`pglite/`, `storage/`, `mail/`).
 * - `postgres`: the cluster; `DATABASE_URL`.
 */
export type Adapter = "memory" | "pglite" | "postgres";

export interface RuntimeOptions {
  adapter?: Adapter;
  /** The folder for the local run; `false` keeps nothing on disk (tests). */
  dataDir?: string | false;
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
  const dataDir = options.dataDir === false ? undefined : (options.dataDir ?? process.env.FORECODE_DATA_DIR);
  // Locally mail is printed (a magic link is one click away) and kept in the data folder.
  const localMail = (): Mail => (options.dataDir === false ? new MemoryMail() : new OutboxMail(dataDir && join(dataDir, "mail")));
  if (adapter === "memory") return { ...memoryPorts(), mail: localMail() };

  let sql: SqlClient;
  let close: () => Promise<void>;
  let storage: ObjectStorage;
  let mail: Mail;
  if (adapter === "pglite") {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite(dataDir && join(dataDir, "pglite"));
    sql = fromPglite(db);
    close = () => db.close();
    storage = dataDir ? new FileStorage(join(dataDir, "storage")) : new MemoryStorage();
    mail = localMail();
  } else {
    const url = options.databaseUrl ?? process.env.DATABASE_URL;
    if (!url) throw new Error("DATABASE_URL is not set");
    const { default: postgres } = await import("postgres");
    const client = postgres(url, { max: 10 });
    sql = fromPostgresJs(client as never);
    close = () => client.end();
    // S3 and SMTP adapters for the cluster follow; until then these stay in memory.
    storage = new MemoryStorage();
    mail = new MemoryMail();
  }
  await migrate(sql);
  return {
    store: new PostgresStore(sql),
    log: new PostgresEventLog(sql),
    // NATS follows; in one process the in-memory bus delivers the same.
    bus: new MemoryBus(),
    storage,
    mail,
    clock: systemClock,
    ids: randomIds,
    close,
  };
}

/** Fresh ports for one test: in memory, or PGlite when `FORECODE_ADAPTER=pglite`; nothing on disk. */
export async function testPorts(): Promise<Ports> {
  const adapter = adapterFromEnv();
  if (adapter === "postgres") throw new Error("tests run on memory or pglite, not on a shared database");
  return adapter === "memory"
    ? { ...memoryPorts(), store: new MemoryStore(), log: new MemoryEventLog() }
    : createPorts({ adapter: "pglite", dataDir: false });
}
