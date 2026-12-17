import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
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
