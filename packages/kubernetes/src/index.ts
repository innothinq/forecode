import { envSecrets, randomIds, systemClock, type Ports } from "@forecode/core";
import { MemoryBus, MemoryEventLog, MemoryMail, MemoryStorage, MemoryStore } from "@forecode/memory";
import { fromPostgresJs, migrate, PostgresEventLog, PostgresStore } from "./database.ts";
import { mailFromUrl } from "./mail.ts";

export * from "./database.ts";
export * from "./manifests.ts";
export { mailFromUrl } from "./mail.ts";

/**
 * The ports in a Kubernetes cluster: the database is PostgreSQL (`DATABASE_URL`, from the platform's
 * secret `<service>-db`), mail goes out as the secret `mail-url` says (as `MAIL_SENDER` when a mailbox
 * may send only as itself), secrets are the environment.
 * Bus (NATS) and storage (S3) adapters follow; until then they stay in memory.
 */
export async function createPorts(): Promise<Ports> {
  const secrets = envSecrets();
  const url = process.env.DATABASE_URL;
  const mailUrl = await secrets.get("mail-url");
  const mail = mailUrl ? mailFromUrl(mailUrl, process.env.MAIL_FROM, process.env.MAIL_SENDER || undefined) : new MemoryMail();
  const base = { bus: new MemoryBus(), storage: new MemoryStorage(), mail, secrets, clock: systemClock, ids: randomIds };
  if (!url) return { ...base, store: new MemoryStore(), log: new MemoryEventLog(), close: async () => {} };
  const { default: postgres } = await import("postgres");
  const client = postgres(url, { max: 10, onnotice: () => {} }); // the "skipping" notices of migrate
  const sql = fromPostgresJs(client as never);
  await migrate(sql);
  return { ...base, store: new PostgresStore(sql), log: new PostgresEventLog(sql), close: () => client.end() };
}
