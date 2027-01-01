import { envSecrets, randomIds, systemClock, type Ports } from "@forecode/core";
import { MemoryEventLog, MemoryMail, MemoryStore } from "@forecode/memory";
import { fromPostgresJs, migrate, PostgresEventLog, PostgresStore } from "./database.ts";
import { natsBus, noBus } from "./bus.ts";
import { mailFromUrl } from "./mail.ts";
import { storageFromEnv } from "./storage.ts";

export * from "./database.ts";
export * from "./manifests.ts";
export { mailFromUrl } from "./mail.ts";
export { s3Storage, storageFromEnv, type S3Config } from "./storage.ts";
export { natsBus, type BusCredentials } from "./bus.ts";

/**
 * The ports in a Kubernetes cluster: the database is PostgreSQL (`DATABASE_URL`, from the platform's
 * secret `<service>-db`), mail goes out as the secret `mail-url` says (as `MAIL_SENDER` when a mailbox
 * may send only as itself), secrets are the environment.
 * The bus is the workspace's on forecode.dev (`FORECODE_BUS`, which a lead connects); without it
 * publishing and subscribing fail, so no event is lost unseen. Objects are kept in any store that speaks S3 (`S3_…`, from the
 * secret `<service>-s3`); without one storing fails, so no file is lost unseen either.
 */
export async function createPorts(): Promise<Ports> {
  const secrets = envSecrets();
  const url = process.env.DATABASE_URL;
  const mailUrl = await secrets.get("mail-url");
  const mail = mailUrl ? mailFromUrl(mailUrl, process.env.MAIL_FROM, process.env.MAIL_SENDER || undefined) : new MemoryMail();
  const access = await secrets.get("forecode-bus");
  const bus = access ? natsBus(access) : noBus;
  const base = { bus, storage: storageFromEnv(), mail, secrets, clock: systemClock, ids: randomIds };
  if (!url) return { ...base, store: new MemoryStore(), log: new MemoryEventLog(), close: async () => bus.close() };
  const { default: postgres } = await import("postgres");
  const client = postgres(url, { max: 10, onnotice: () => {} }); // the "skipping" notices of migrate
  const sql = fromPostgresJs(client as never);
  await migrate(sql);
  return { ...base, store: new PostgresStore(sql), log: new PostgresEventLog(sql), close: async () => {
    await bus.close();
    await client.end();
  } };
}
