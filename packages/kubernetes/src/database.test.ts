import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "vitest";
import { eventLogSuite, storeSuite } from "@forecode/conformance";
import { fromPglite, fromPostgresJs, migrate, PostgresEventLog, PostgresStore } from "./database.ts";

async function database() {
  const db = new PGlite();
  const sql = fromPglite(db);
  await migrate(sql);
  return { sql, close: () => db.close() };
}

storeSuite("postgres (pglite)", async () => {
  const { sql, close } = await database();
  return { subject: new PostgresStore(sql), close };
});

eventLogSuite("postgres (pglite)", async () => {
  const { sql, close } = await database();
  return { subject: new PostgresEventLog(sql), close };
});

// Against a real server too, when one is given (concurrent writers, the driver of the cluster):
// FORECODE_TEST_DATABASE_URL=postgres://… pnpm test. Each test gets a schema of its own; with
// FORECODE_TEST_CITUS=1 a distributed one, as a workspace has on Citus (schema-based sharding).
const server = process.env.FORECODE_TEST_DATABASE_URL;
const citus = process.env.FORECODE_TEST_CITUS === "1";
if (server) {
  const { default: postgres } = await import("postgres");
  const real = async () => {
    const schema = `t_${Math.random().toString(36).slice(2, 10)}`;
    const admin = postgres(server, { max: 1, onnotice: () => {} });
    await admin.unsafe(`create schema ${schema}`);
    if (citus) await admin.unsafe(`select citus_schema_distribute('${schema}')`);
    await admin.end();
    const client = postgres(server, { max: 4, onnotice: () => {}, connection: { search_path: schema } });
    const sql = fromPostgresJs(client as never);
    await migrate(sql);
    return { sql, close: () => client.end() };
  };
  storeSuite("postgres (server)", async () => {
    const { sql, close } = await real();
    return { subject: new PostgresStore(sql), close };
  });
  eventLogSuite("postgres (server)", async () => {
    const { sql, close } = await real();
    return { subject: new PostgresEventLog(sql), close };
  });
}

describe.skipIf(!server)("postgres (server): services in schemas of their own", () => {
  it("append without waiting for each other", async () => {
    const { default: postgres } = await import("postgres");
    const schemas = ["a", "b"].map((s) => `t_${s}${Math.random().toString(36).slice(2, 8)}`);
    const admin = postgres(server!, { max: 1, onnotice: () => {} });
    const clients = schemas.map((schema) => postgres(server!, { max: 2, onnotice: () => {}, connection: { search_path: schema } }));
    try {
      for (const schema of schemas) {
        await admin.unsafe(`create schema ${schema}`);
        if (citus) await admin.unsafe(`select citus_schema_distribute('${schema}')`);
      }
      const [a, b] = clients.map((c) => fromPostgresJs(c as never));
      for (const sql of [a!, b!]) await migrate(sql);
      // b's append stops inside its transaction, after it took its lock
      let release!: () => void;
      const held = new Promise<void>((resolve) => (release = resolve));
      let locked!: () => void;
      const taken = new Promise<void>((resolve) => (locked = resolve));
      const pausing = {
        query: b!.query.bind(b),
        transaction: <T>(fn: (tx: typeof b) => Promise<T>) =>
          b!.transaction((tx) =>
            fn({
              ...tx,
              query: async (text: string, params?: unknown[]) => {
                const rows = await tx.query(text, params);
                if (text.includes("pg_advisory_xact_lock")) {
                  locked();
                  await held;
                }
                return rows as never;
              },
            } as never),
          ),
      };
      const waiting = new PostgresEventLog(pausing as never).append({ type: "reading", id: "1" }, [{ type: "created", payload: {} }], { expectedVersion: 0 });
      await taken;
      const appended = await Promise.race([
        new PostgresEventLog(a!).append({ type: "reading", id: "1" }, [{ type: "created", payload: {} }], { expectedVersion: 0 }).then(() => "appended"),
        new Promise((resolve) => setTimeout(() => resolve("waited"), 3000)),
      ]);
      release();
      await waiting;
      expect(appended).toBe("appended");
    } finally {
      for (const c of clients) await c.end();
      for (const schema of schemas) await admin.unsafe(`drop schema if exists ${schema} cascade`);
      await admin.end();
    }
  });
});

describe("postgres: the event log is append-only", () => {
  it("refuses UPDATE, DELETE and TRUNCATE", async () => {
    const { sql, close } = await database();
    try {
      await new PostgresEventLog(sql).append({ type: "reading", id: "a" }, [{ type: "created", payload: {} }], { expectedVersion: 0 });
      await expect(sql.query(`update fc_event set type = 'x'`)).rejects.toThrow(/append-only/);
      await expect(sql.query(`delete from fc_event`)).rejects.toThrow(/append-only/);
      await expect(sql.query(`truncate fc_event`)).rejects.toThrow(/append-only/);
    } finally {
      await close();
    }
  });

  it("migrates twice without error", async () => {
    const { sql, close } = await database();
    try {
      await expect(migrate(sql)).resolves.toBeUndefined();
    } finally {
      await close();
    }
  });
});
