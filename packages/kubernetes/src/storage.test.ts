import { createServer } from "node:http";
import { storageSuite } from "@forecode/conformance";
import { describe, expect, it } from "vitest";
import { s3Storage, storageFromEnv } from "./storage.ts";

const env = { S3_ENDPOINT: "http://localhost:1", S3_BUCKET: "b", S3_ACCESS_KEY_ID: "k", S3_SECRET_ACCESS_KEY: "s" };

it("without a store, storing fails instead of losing the file; half a configuration is a mistake", async () => {
  await expect(storageFromEnv({}).put("a", new Uint8Array())).rejects.toThrow(/no object storage/);
  await expect(storageFromEnv({}).get("a")).rejects.toThrow(/no object storage/);
  expect(() => storageFromEnv({ ...env, S3_BUCKET: "", S3_SECRET_ACCESS_KEY: undefined })).toThrow("object storage: S3_BUCKET, S3_SECRET_ACCESS_KEY not set");
});

it("lists over several pages, and tells a missing object from a missing bucket", async () => {
  const server = createServer((req, res) => {
    const url = new URL(req.url!, "http://x");
    if (url.pathname.startsWith("/gone")) return void res.writeHead(404).end("<Error><Code>NoSuchBucket</Code><Message>no bucket</Message></Error>");
    if (!url.searchParams.has("list-type")) return void res.writeHead(404).end("<Error><Code>NoSuchKey</Code></Error>");
    res.end(
      url.searchParams.get("continuation-token") === "t&1"
        ? "<R><IsTruncated>false</IsTruncated><Contents><Key>a&amp;lt;</Key></Contents></R>"
        : "<R><IsTruncated>true</IsTruncated><NextContinuationToken>t&amp;1</NextContinuationToken><Contents><Key>b</Key></Contents></R>",
    );
  });
  await new Promise<void>((done) => server.listen(0, done));
  const endpoint = `http://localhost:${(server.address() as { port: number }).port}`;
  const at = (bucket: string) => s3Storage({ endpoint, bucket, accessKeyId: "k", secretAccessKey: "s" });
  expect(await at("b").list("")).toEqual(["a&lt;", "b"]);
  expect(await at("b").get("none")).toBeUndefined();
  await expect(at("gone").get("none")).rejects.toThrow(/404 NoSuchBucket no bucket/);
  await expect(at("gone").delete("none")).rejects.toThrow(/NoSuchBucket/);
  server.close();
});

/** An S3 server that takes the key `test`/`test-secret` and lets it make buckets (see CI): `http://localhost:8333`. */
const url = process.env.FORECODE_TEST_S3_URL ?? "";

describe.skipIf(!url)("on a real server", () => {
  let n = 0;
  storageSuite("S3", async () => {
    const config = { endpoint: url, bucket: `t${Date.now()}x${n++}`, accessKeyId: "test", secretAccessKey: "test-secret" };
    const { AwsClient } = await import("aws4fetch");
    const made = await new AwsClient({ ...config, service: "s3", region: "us-east-1" }).fetch(`${url}/${config.bucket}`, { method: "PUT" });
    if (!made.ok) throw new Error(`bucket: ${made.status} ${await made.text()}`);
    return { subject: s3Storage(config) };
  });

  it("refuses a wrong key", async () => {
    await expect(s3Storage({ endpoint: url, bucket: "b", accessKeyId: "test", secretAccessKey: "wrong" }).list("")).rejects.toThrow(/403/);
  });
});
