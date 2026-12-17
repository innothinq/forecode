import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";
import { checkSecretName, envSecrets, randomIds, systemClock, type Mail, type ObjectStorage, type Ports, type Secrets } from "@forecode/core";
import { fromPglite, mailFromUrl, migrate, PostgresEventLog, PostgresStore } from "@forecode/kubernetes";
import { MemoryBus, MemoryMail, MemorySecrets, MemoryStorage } from "@forecode/memory";

/**
 * The local run: the cluster on a laptop with nothing to start. The database is the Kubernetes target's
 * PostgreSQL in-process (PGlite); storage, mail and secrets are folders. With a data folder
 * (`.forecode/` by `forecode dev --persist`) everything survives a restart; with `false` nothing is
 * kept (tests).
 */
export async function createPorts(options: { dataDir?: string | false } = {}): Promise<Ports> {
  const dataDir = options.dataDir === false ? undefined : (options.dataDir ?? process.env.FORECODE_DATA_DIR);
  const local = dataDir ? localLayout(dataDir) : undefined;
  const ephemeral = options.dataDir === false;
  const secrets: Secrets = ephemeral ? new MemorySecrets() : local ? new FileSecrets(local.secrets, envSecrets()) : envSecrets();
  const mailUrl = ephemeral ? undefined : await secrets.get("mail-url");
  const mail: Mail = ephemeral ? new MemoryMail() : mailUrl ? mailFromUrl(mailUrl, process.env.MAIL_FROM) : new OutboxMail(local?.mail);
  const { PGlite } = await import("@electric-sql/pglite");
  if (local) await mkdir(local.db, { recursive: true }); // PGlite creates only the last folder
  const db = new PGlite(local?.db);
  const sql = fromPglite(db);
  await migrate(sql);
  return {
    store: new PostgresStore(sql),
    log: new PostgresEventLog(sql),
    bus: new MemoryBus(),
    storage: local ? new FileStorage(local.data) : new MemoryStorage(),
    mail,
    secrets,
    clock: systemClock,
    ids: randomIds,
    close: () => db.close(),
  };
}

/** Where the local run keeps things, below one folder (`.forecode/` of the service). */
export function localLayout(root: string) {
  return {
    /** PostgreSQL (PGlite) */
    db: join(root, "db"),
    /** Objects, what S3 holds in the cluster */
    data: join(root, "data"),
    /** Sent mail as `.eml` */
    mail: join(root, "mail"),
    /** One file per secret, named like the secret */
    secrets: join(root, "secrets"),
  };
}

/** Object storage in a folder: the key is the path below it. */
export class FileStorage implements ObjectStorage {
  constructor(private readonly root: string) {}

  private path(key: string): string {
    const parts = key.split("/");
    if (!key || key.startsWith("/") || parts.some((p) => p === "" || p === "." || p === "..")) {
      throw new Error(`invalid storage key "${key}"`);
    }
    return join(this.root, ...parts);
  }

  async put(key: string, body: Uint8Array): Promise<void> {
    const path = this.path(key);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, body);
  }

  async get(key: string): Promise<Uint8Array | undefined> {
    try {
      return new Uint8Array(await readFile(this.path(key)));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    }
  }

  async delete(key: string): Promise<void> {
    await rm(this.path(key), { force: true });
  }

  async list(prefix: string): Promise<string[]> {
    let entries: string[];
    try {
      entries = await readdir(this.root, { recursive: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
    const keys: string[] = [];
    for (const entry of entries) {
      const key = relative(this.root, join(this.root, entry)).split(sep).join("/");
      if (!key.startsWith(prefix)) continue;
      try {
        await readFile(join(this.root, entry)); // directories fail here
        keys.push(key);
      } catch {}
    }
    return keys.sort();
  }
}

type Message = Parameters<Mail["send"]>[0];

/**
 * Mail for the local run: every message is printed with its links (a magic link is one click away)
 * and, with a folder, written there as an `.eml` that any mail program opens.
 */
export class OutboxMail implements Mail {
  private count = 0;
  constructor(
    private readonly dir?: string,
    private readonly print: (line: string) => void = (line) => console.info(line),
  ) {}

  async send(message: Message): Promise<void> {
    const links = message.text.match(/https?:\/\/\S+/g) ?? [];
    this.print([`✉  ${message.to.join(", ")}: ${message.subject}`, ...links.map((l) => `   ${l}`)].join("\n"));
    if (!this.dir) return;
    await mkdir(this.dir, { recursive: true });
    const name = `${new Date().toISOString().replace(/[:.]/g, "-")}-${++this.count}.eml`;
    await writeFile(join(this.dir, name), eml(message));
  }
}

function eml(message: Message): string {
  const head = [...(message.from ? [`From: ${message.from}`] : []), `To: ${message.to.join(", ")}`, `Subject: ${message.subject}`, "MIME-Version: 1.0"];
  if (!message.html) return [...head, "Content-Type: text/plain; charset=utf-8", "", message.text, ""].join("\r\n");
  const b = "forecode-boundary";
  return [
    ...head,
    `Content-Type: multipart/alternative; boundary="${b}"`,
    "",
    `--${b}`,
    "Content-Type: text/plain; charset=utf-8",
    "",
    message.text,
    `--${b}`,
    "Content-Type: text/html; charset=utf-8",
    "",
    message.html,
    `--${b}--`,
    "",
  ].join("\r\n");
}

/**
 * Secrets as files (`secrets/signing-key`), for the local run; a secret without a file comes from the
 * fallback (the environment), so `SIGNING_KEY=… forecode dev` works too.
 */
export class FileSecrets implements Secrets {
  constructor(
    private readonly dir: string,
    private readonly fallback?: Secrets,
  ) {}

  async get(name: string): Promise<string | undefined> {
    try {
      return (await readFile(join(this.dir, checkSecretName(name)), "utf8")).trimEnd();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      return this.fallback?.get(name);
    }
  }
}
