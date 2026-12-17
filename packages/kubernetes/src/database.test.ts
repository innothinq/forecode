import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "vitest";
import { eventLogSuite, storeSuite } from "@forecode/conformance";
import { fromPglite, migrate, PostgresEventLog, PostgresStore } from "./database.ts";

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
      await migrate(sql);
    } finally {
      await close();
    }
  });
});
