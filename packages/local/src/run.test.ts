import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { createPorts } from "./index.ts";

it("keeps database, files, mail and secrets of the local run in .forecode/ across a restart", async () => {
  const dir = await mkdtemp(join(tmpdir(), "forecode-run-"));
  await mkdir(join(dir, "secrets"));
  await writeFile(join(dir, "secrets", "signing-key"), "lokal");
  const info = vi.spyOn(console, "info").mockImplementation(() => {});
  try {
    const first = await createPorts({ dataDir: dir });
    await first.log.append({ type: "reading", id: "a" }, [{ type: "created", payload: {} }], { expectedVersion: 0 });
    await first.storage.put("videos/intro.json", new TextEncoder().encode("{}"));
    await first.mail.send({ to: ["ayse@example.org"], subject: "Anmelden", text: "http://localhost:3000/login/x" });
    await first.close();

    const second = await createPorts({ dataDir: dir });
    expect(await second.log.readStream({ type: "reading", id: "a" })).toHaveLength(1);
    expect(await second.storage.list("videos/")).toEqual(["videos/intro.json"]);
    expect(await second.secrets.get("signing-key")).toBe("lokal");
    await second.close();

    expect((await readdir(dir)).sort()).toEqual(["data", "db", "mail", "secrets"]);
    expect((await readdir(join(dir, "mail"))).length).toBe(1);
    expect(info.mock.calls[0]![0]).toContain("http://localhost:3000/login/x");
  } finally {
    info.mockRestore();
    await rm(dir, { recursive: true, force: true });
  }
});

it("creates the data folder when it does not exist yet", async () => {
  const root = await mkdtemp(join(tmpdir(), "forecode-run-"));
  const dir = join(root, "service", ".forecode");
  try {
    const ports = await createPorts({ dataDir: dir });
    await ports.log.append({ type: "reading", id: "a" }, [{ type: "created", payload: {} }], { expectedVersion: 0 });
    await ports.close();
    expect(await readdir(dir)).toContain("db");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
