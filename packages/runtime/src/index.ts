import { envSecrets, randomIds, systemClock, type Mail, type ObjectStorage, type Ports, type Secrets } from "@forecode/core";
import { FileSecrets, FileStorage, localLayout, OutboxMail } from "@forecode/local";
import { MemoryBus, MemoryEventLog, MemoryMail, MemorySecrets, MemoryStorage, MemoryStore, memoryPorts } from "@forecode/memory";
import { mailFromUrl } from "@forecode/mail";
import { fromPglite, fromPostgresJs, migrate, PostgresEventLog, PostgresStore, type SqlClient } from "@forecode/postgres";

/**
 * Picks the adapters for where the service runs. The service never knows which:
 *
 * - `memory`: tests and the fastest local run; nothing to start, nothing kept.
 * - `pglite`: PostgreSQL in-process. With a data folder (`FORECODE_DATA_DIR`, `.forecode/` by
 *   `forecode dev --persist`) everything is kept there: `db/`, `data/` (S3), `mail/`, `secrets/`.
 * - `postgres`: the cluster; `DATABASE_URL`.
 */
export type Adapter = "memory" | "pglite" | "postgres";

export interface RuntimeOptions {
  adapter?: Adapter;
  /** The folder for the local run; `false` keeps nothing on disk (tests). */
  dataDir?: string | false;
  /** The secret that says how mail goes out (`smtps://…`); when it is set, also locally. Default `mail-url`. */
  mailSecret?: string;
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
  const local = dataDir ? localLayout(dataDir) : undefined;
  // Locally mail is printed (a magic link is one click away) and kept in the data folder.
  const localMail = (): Mail => (options.dataDir === false ? new MemoryMail() : new OutboxMail(local?.mail));
  const localSecrets = (): Secrets =>
    options.dataDir === false ? new MemorySecrets() : local ? new FileSecrets(local.secrets, envSecrets()) : envSecrets();
  const withMail = async (ports: Ports): Promise<Ports> => {
    if (options.dataDir === false) return ports;
    const url = await ports.secrets.get(options.mailSecret ?? "mail-url");
    return url ? { ...ports, mail: mailFromUrl(url, process.env.MAIL_FROM) } : ports;
  };
  if (adapter === "memory") return withMail({ ...memoryPorts(), mail: localMail(), secrets: localSecrets() });

  let sql: SqlClient;
  let close: () => Promise<void>;
  let storage: ObjectStorage;
  let mail: Mail;
  let secrets: Secrets;
  if (adapter === "pglite") {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite(local?.db);
    sql = fromPglite(db);
    close = () => db.close();
    storage = local ? new FileStorage(local.data) : new MemoryStorage();
    mail = localMail();
    secrets = localSecrets();
  } else {
    const url = options.databaseUrl ?? process.env.DATABASE_URL;
    if (!url) throw new Error("DATABASE_URL is not set");
    const { default: postgres } = await import("postgres");
    const client = postgres(url, { max: 10 });
    sql = fromPostgresJs(client as never);
    close = () => client.end();
    // The S3 adapter for the cluster follows; until then objects stay in memory.
    storage = new MemoryStorage();
    mail = new MemoryMail();
    // The service's Kubernetes secrets, as environment variables (forecode.service.ts `secrets`).
    secrets = envSecrets();
  }
  await migrate(sql);
  return withMail({
    store: new PostgresStore(sql),
    log: new PostgresEventLog(sql),
    // NATS follows; in one process the in-memory bus delivers the same.
    bus: new MemoryBus(),
    storage,
    mail,
    secrets,
    clock: systemClock,
    ids: randomIds,
    close,
  });
}

/** Fresh ports for one test: in memory, or PGlite when `FORECODE_ADAPTER=pglite`; nothing on disk. */
export async function testPorts(): Promise<Ports> {
  const adapter = adapterFromEnv();
  if (adapter === "postgres") throw new Error("tests run on memory or pglite, not on a shared database");
  return adapter === "memory"
    ? { ...memoryPorts(), store: new MemoryStore(), log: new MemoryEventLog() }
    : createPorts({ adapter: "pglite", dataDir: false });
}
