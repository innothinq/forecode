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
// FORECODE_TEST_DATABASE_URL=postgres://… pnpm test. Each test gets a schema of its own.
const server = process.env.FORECODE_TEST_DATABASE_URL;
if (server) {
  const { default: postgres } = await import("postgres");
  const real = async () => {
    const schema = `t_${Math.random().toString(36).slice(2, 10)}`;
    const admin = postgres(server, { max: 1, onnotice: () => {} });
    await admin.unsafe(`create schema ${schema}`);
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
