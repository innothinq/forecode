import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseRoute, type ServiceDescriptor } from "@forecode/core";

/**
 * Connects a service to the platform that runs it (forecode.dev): registers the deployment of one
 * environment there with what the service says of itself, and keeps the settings the platform's calls
 * need (`FORECODE_DEPLOYMENT`, `FORECODE_PLATFORM`) for `forecode manifests --environment`.
 */

export const ENVIRONMENTS = ["production", "staging", "preview"] as const;
export const CLUSTERS = ["forecode", "kubernetes", "aws", "azure"] as const;
export type Environment = (typeof ENVIRONMENTS)[number];
export type Cluster = (typeof CLUSTERS)[number];

export interface ConnectOptions {
  service: ServiceDescriptor;
  /** The platform's address: `https://forecode.dev`. */
  platform: string;
  /** The product on the platform the service belongs to. */
  product: string;
  environment: Environment;
  cluster: Cluster;
  /** The runtime API's address; from the service's first route unless given. */
  url?: string;
  /** A personal token of the platform with the write scope (AI & MCP). */
  token: string;
  fetch?: typeof fetch;
}

/** The runtime API of a service under its first route: `https://readings.example.com/_forecode/runtime`. */
export function runtimeUrl(service: ServiceDescriptor): string {
  const { host, path } = parseRoute(service.routes[0]!);
  return `https://${host}${path === "/" ? "" : path}/_forecode/runtime`;
}

export async function connect(options: ConnectOptions): Promise<{ id: string; settings: Record<string, string> }> {
  if (!ENVIRONMENTS.includes(options.environment)) throw new Error(`--environment: one of ${ENVIRONMENTS.join(", ")}`);
  if (!CLUSTERS.includes(options.cluster)) throw new Error(`--cluster: one of ${CLUSTERS.join(", ")}`);
  const platform = new URL(options.platform).origin;
  const body = { productId: options.product, name: options.service.name, environment: options.environment, cluster: options.cluster, url: options.url ?? runtimeUrl(options.service) };
  const response = await (options.fetch ?? fetch)(`${platform}/api/deployments/connect`, {
    method: "POST",
    headers: { authorization: `Bearer ${options.token}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const answer = (await response.json().catch(() => ({}))) as { id?: string; error?: string; message?: string };
  if (response.status === 401) throw new Error(`${platform} does not know this token: make one with the write scope under AI & MCP`);
  if (!response.ok || !answer.id) throw new Error(`${platform}: ${answer.message ?? answer.error ?? response.status}`);
  return { id: answer.id, settings: { FORECODE_DEPLOYMENT: answer.id, FORECODE_PLATFORM: platform } };
}

/** Where the settings of an environment are kept in the service: `.forecode/platform.staging.env`. */
export const settingsFile = (dir: string, environment: string) => join(dir, ".forecode", `platform.${environment}.env`);

export async function saveSettings(dir: string, environment: string, settings: Record<string, string>): Promise<string> {
  const file = settingsFile(dir, environment);
  await mkdir(join(dir, ".forecode"), { recursive: true });
  await writeFile(file, Object.entries(settings).map(([k, v]) => `${k}=${v}\n`).join(""));
  return file;
}

/** The settings of an environment, if it was connected; none otherwise. */
export async function loadSettings(dir: string, environment: string): Promise<Record<string, string>> {
  const text = await readFile(settingsFile(dir, environment), "utf8").catch(() => "");
  return Object.fromEntries(text.split("\n").filter((line) => line.includes("=")).map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]));
}
