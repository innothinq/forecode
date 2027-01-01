import { AwsClient } from "aws4fetch";
import { checkStorageKey, type ObjectStorage } from "@forecode/core";

/** Where the objects are: any store that speaks S3 (SeaweedFS, MinIO, AWS, Hetzner …). */
export interface S3Config {
  /** `https://s3.example.com`, without the bucket. */
  endpoint: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  /** Default `us-east-1`; most stores outside AWS take any. */
  region?: string;
}

const missing = () =>
  Promise.reject(new Error("no object storage: set S3_ENDPOINT, S3_BUCKET, S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY (the secret <service>-s3)"));
/** Without a store nothing pretends to be kept. */
export const noStorage: ObjectStorage = { put: missing, get: missing, delete: missing, list: missing };

/** The store of the environment, or `noStorage` when none is set; a part of the settings is a mistake. */
export function storageFromEnv(env: Record<string, string | undefined> = process.env): ObjectStorage {
  const settings = { S3_ENDPOINT: env.S3_ENDPOINT, S3_BUCKET: env.S3_BUCKET, S3_ACCESS_KEY_ID: env.S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY: env.S3_SECRET_ACCESS_KEY };
  const absent = Object.entries(settings).filter(([, value]) => !value).map(([name]) => name);
  if (absent.length === 4) return noStorage;
  if (absent.length > 0) throw new Error(`object storage: ${absent.join(", ")} not set`);
  return s3Storage({
    endpoint: settings.S3_ENDPOINT!,
    bucket: settings.S3_BUCKET!,
    accessKeyId: settings.S3_ACCESS_KEY_ID!,
    secretAccessKey: settings.S3_SECRET_ACCESS_KEY!,
    ...(env.S3_REGION ? { region: env.S3_REGION } : {}),
  });
}

const entity: Record<string, string> = { lt: "<", gt: ">", quot: '"', apos: "'", amp: "&" };
const unescape = (text: string) =>
  text.replace(/&(?:#x([0-9a-f]+)|#(\d+)|(lt|gt|quot|apos|amp));/gi, (_, hex?: string, dec?: string, name?: string) =>
    name ? entity[name.toLowerCase()]! : String.fromCodePoint(hex ? parseInt(hex, 16) : Number(dec)),
  );
const tag = (xml: string, name: string) => new RegExp(`<${name}>([^<]*)</${name}>`).exec(xml)?.[1];
const encode = (part: string) => encodeURIComponent(part).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

/** Object storage over S3, path-style (`endpoint/bucket/key`), as every store understands it. The bucket exists already. */
export function s3Storage(config: S3Config): ObjectStorage {
  const client = new AwsClient({
    accessKeyId: config.accessKeyId,
    secretAccessKey: config.secretAccessKey,
    service: "s3",
    region: config.region ?? "us-east-1",
    retries: 3,
  });
  const bucket = `${config.endpoint.replace(/\/+$/, "")}/${encode(config.bucket)}`;
  const url = (key: string) => `${bucket}/${checkStorageKey(key).split("/").map(encode).join("/")}`;
  const failed = async (what: string, response: Response) => {
    const body = await response.text();
    return new Error(`object storage: ${what}: ${response.status} ${tag(body, "Code") ?? ""} ${tag(body, "Message") ?? ""}`.trimEnd());
  };

  return {
    async put(key, body, options = {}) {
      const response = await client.fetch(url(key), {
        method: "PUT",
        body: body as Uint8Array<ArrayBuffer>,
        headers: { "content-type": options.contentType ?? "application/octet-stream" },
      });
      if (!response.ok) throw await failed(`put ${key}`, response);
      await response.arrayBuffer();
    },

    async get(key) {
      const response = await client.fetch(url(key));
      if (response.ok) return new Uint8Array(await response.arrayBuffer());
      const error = await failed(`get ${key}`, response);
      // A missing object is an answer; a missing bucket is a mistake.
      if (response.status === 404 && !error.message.includes("NoSuchBucket")) return undefined;
      throw error;
    },

    async delete(key) {
      const response = await client.fetch(url(key), { method: "DELETE" });
      if (response.ok) {
        await response.arrayBuffer();
        return;
      }
      const error = await failed(`delete ${key}`, response);
      if (response.status !== 404 || error.message.includes("NoSuchBucket")) throw error;
    },

    async list(prefix) {
      const keys: string[] = [];
      let token: string | undefined;
      do {
        const query = new URLSearchParams({ "list-type": "2", prefix, ...(token ? { "continuation-token": token } : {}) });
        const response = await client.fetch(`${bucket}?${query}`);
        if (!response.ok) throw await failed(`list ${prefix}`, response);
        const xml = await response.text();
        for (const [, key] of xml.matchAll(/<Key>([^<]*)<\/Key>/g)) keys.push(unescape(key!));
        token = tag(xml, "IsTruncated") === "true" ? unescape(tag(xml, "NextContinuationToken") ?? "") || undefined : undefined;
      } while (token);
      return keys.sort();
    },
  };
}
