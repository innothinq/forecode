import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { connect, loadSettings, runtimeUrl, saveSettings } from "./connect.ts";
import { specOf, tellSpec } from "./check.ts";
import { main } from "./main.ts";
import { newService } from "./scaffold.ts";

describe("forecode CLI", () => {
  let dir: string | undefined;
  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  it("scaffolds a service with domain, application, test and descriptor", async () => {
    dir = await mkdtemp(join(tmpdir(), "forecode-"));
    const service = await newService(join(dir, "accounts"), "accounts");
    expect(await readFile(join(service, "forecode.service.ts"), "utf8")).toContain(`name: "accounts"`);
    expect(await readFile(join(service, "src/domain/accounts.ts"), "utf8")).toContain("RuleError");
    expect(await readFile(join(service, "test/accounts.test.ts"), "utf8")).toContain("testPorts");
    expect(tellSpec(await specOf(service))).toEqual({ ok: true, text: "1 requirements, 1 of 1 criteria tested" });
    await rm(join(service, "test/accounts.test.ts"));
    expect(tellSpec(await specOf(service))).toEqual({ ok: false, text: "ACC-001-AC1: no test names it\n1 requirements, 0 of 1 criteria tested" });
    await expect(newService(join(dir, "accounts"), "accounts")).rejects.toThrow(/exists/);
    await expect(newService(join(dir, "Bad_Name"), "Bad_Name")).rejects.toThrow(/lower case/);
  });

  it("renders the manifests of a service's descriptor", async () => {
    const out = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    try {
      const code = await main(["manifests", "--image", "ghcr.io/example/readings:1", "--service", "examples/readings/forecode.service.ts"]);
      expect(code).toBe(0);
      const list = JSON.parse(String(out.mock.calls[0]![0]));
      expect(list.items.map((m: { kind: string }) => m.kind)).toEqual(["Namespace", "Deployment", "Service", "Gateway", "HTTPRoute", "CronJob"]);
    } finally {
      out.mockRestore();
    }
  });

  it("connects a service to the platform with what it says of itself, and keeps the settings", async () => {
    const service = { name: "readings", routes: ["example.org/readings"], uses: {} };
    expect(runtimeUrl(service)).toBe("https://example.org/readings/_forecode/runtime");
    const sent: { url: string; auth: string | null; body: unknown }[] = [];
    const platform = (async (url: string, init: RequestInit) => {
      sent.push({ url, auth: new Headers(init.headers).get("authorization"), body: JSON.parse(init.body as string) });
      return Response.json({ id: "dep-7" });
    }) as typeof fetch;
    const result = await connect({ service, platform: "https://forecode.dev/app", product: "p-1", environment: "staging", cluster: "aws", token: "fcd_x", fetch: platform });
    expect(sent).toEqual([
      {
        url: "https://forecode.dev/api/deployments/connect",
        auth: "Bearer fcd_x",
        body: { productId: "p-1", name: "readings", environment: "staging", cluster: "aws", url: "https://example.org/readings/_forecode/runtime" },
      },
    ]);
    expect(result).toEqual({ id: "dep-7", settings: { FORECODE_DEPLOYMENT: "dep-7", FORECODE_PLATFORM: "https://forecode.dev" } });

    dir = await mkdtemp(join(tmpdir(), "forecode-"));
    await saveSettings(dir, "staging", result.settings);
    expect(await loadSettings(dir, "staging")).toEqual(result.settings);
    expect(await loadSettings(dir, "production")).toEqual({});
  });

  it("tells why the platform refused a connection", async () => {
    const service = { name: "readings", routes: ["readings.example.com"], uses: {} };
    const answer = (status: number, body: unknown) => (async () => Response.json(body, { status })) as unknown as typeof fetch;
    const options = { service, platform: "https://forecode.dev", product: "p-1", environment: "staging" as const, cluster: "kubernetes" as const, token: "t" };
    await expect(connect({ ...options, fetch: answer(401, {}) })).rejects.toThrow(/make one with the write scope under AI & MCP/);
    await expect(connect({ ...options, fetch: answer(422, { error: "deployment.taken", message: "This service is connected in this environment already." }) })).rejects.toThrow(
      /connected in this environment already/,
    );
    await expect(connect({ ...options, environment: "qa" as never })).rejects.toThrow(/--environment: one of production, staging, preview/);
  });

  it("prints help for an unknown command", async () => {
    const out = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    try {
      expect(await main(["frobnicate"])).toBe(1);
      expect(String(out.mock.calls[0]![0])).toContain("forecode test");
    } finally {
      out.mockRestore();
    }
  });
});
