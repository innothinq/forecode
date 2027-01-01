import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { createClient, contract, handler } from "@forecode/api";
import { eventLogSuite, storeSuite } from "@forecode/conformance";
import { RuleError, type Ports } from "@forecode/core";
import { memoryPorts } from "@forecode/memory";
import { describe, expect, it } from "vitest";
import { readingsApi, type ReadingsApi } from "../../../examples/readings/src/api.ts";
import { createTable, DynamoEventLog, DynamoStore } from "../src/index.ts";

/** `docker run -p 8000:8000 amazon/dynamodb-local`, then FORECODE_TEST_DYNAMODB_URL=http://localhost:8000. */
const endpoint = process.env.FORECODE_TEST_DYNAMODB_URL ?? "";

describe.skipIf(!endpoint)("DynamoDB", () => {
  const db = new DynamoDBClient({ endpoint, region: "eu-central-1", credentials: { accessKeyId: "test", secretAccessKey: "test" } });
  let n = 0;
  const table = async () => {
    const name = `t${Date.now()}x${n++}`;
    await createTable(db, name);
    return name;
  };

  storeSuite("dynamodb", async () => ({ subject: new DynamoStore(db, await table()) }));
  eventLogSuite("dynamodb", async () => ({ subject: new DynamoEventLog(db, await table()) }));

  it("keeps positions gapless while many streams are written at once", async () => {
    const log = new DynamoEventLog(db, await table());
    await Promise.all(Array.from({ length: 8 }, (_, i) => log.append({ type: "s", id: `${i}` }, [{ type: "a", payload: i }, { type: "b", payload: i }], { expectedVersion: 0 })));
    expect((await log.readAll()).map((e) => e.position)).toEqual(Array.from({ length: 16 }, (_, i) => i + 1));
  });

  it("runs the example service without a change to it", async () => {
    const name = await table();
    const ports: Ports = { ...memoryPorts(), store: new DynamoStore(db, name), log: new DynamoEventLog(db, name) };
    const api = readingsApi(ports);
    const serve = handler(api, { actor: async () => ({ id: "ayse", origin: "person" }) });
    const client = createClient<ReadingsApi>(contract(api), { baseUrl: "http://local", fetch: serve });
    const { id } = await client.readings.create({ title: "Winter reading" });
    await client.readings.addPassage({ id, address: "essays/1" });
    await client.readings.addPassage({ id, address: "letters/1" });
    await client.readings.movePassage({ id, address: "letters/1", to: 0 });
    await expect(client.readings.addPassage({ id, address: "letters/1" })).rejects.toBeInstanceOf(RuleError);
    expect((await client.readings.get({ id })).passages.map((p) => p.address)).toEqual(["letters/1", "essays/1"]);
    expect((await client.readings.mine({})).map((r) => r.id)).toEqual([id]);
    expect(await client.readings.history({ id })).toHaveLength(4);
  });
});
