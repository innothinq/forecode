import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { storageSuite } from "@forecode/conformance";
import { envSecrets } from "@forecode/core";
import { FileSecrets, FileStorage, OutboxMail } from "./index";

storageSuite("local folder", async () => {
  const dir = await mkdtemp(join(tmpdir(), "forecode-storage-"));
  return { subject: new FileStorage(dir), close: () => rm(dir, { recursive: true, force: true }) };
});

describe("local folder storage", () => {
  it("refuses keys that leave the folder", async () => {
    const storage = new FileStorage(join(tmpdir(), "forecode-never-created"));
    for (const key of ["../x", "a/../../x", "/etc/passwd", "a//b", ""]) {
      await expect(storage.put(key, new Uint8Array([1]))).rejects.toThrow(/invalid storage key/);
    }
    expect(await storage.list("")).toEqual([]);
  });
});

describe("local outbox mail", () => {
  it("prints the links and writes an .eml", async () => {
    const dir = await mkdtemp(join(tmpdir(), "forecode-mail-"));
    const lines: string[] = [];
    try {
      await new OutboxMail(dir, (l) => lines.push(l)).send({
        to: ["ayse@example.org"],
        subject: "Anmelden bei Accounts",
        text: "Hier anmelden: http://localhost:3000/login/abc123 (15 Minuten gültig)",
        html: "<a href='http://localhost:3000/login/abc123'>Anmelden</a>",
      });
      expect(lines[0]).toContain("http://localhost:3000/login/abc123");
      const [file] = await readdir(dir);
      const eml = await readFile(join(dir, file!), "utf8");
      expect(eml).toContain("Subject: Anmelden bei Accounts");
      expect(eml).toContain("multipart/alternative");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("local secrets", () => {
  it("reads a file per secret, falls back to the environment, refuses odd names", async () => {
    const dir = await mkdtemp(join(tmpdir(), "forecode-secrets-"));
    try {
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, "signing-key"), "geheim\n");
      const secrets = new FileSecrets(dir, envSecrets({ SMTP_PASSWORD: "aus-env" }));
      expect(await secrets.get("signing-key")).toBe("geheim");
      expect(await secrets.get("smtp-password")).toBe("aus-env");
      expect(await secrets.get("missing")).toBeUndefined();
      await expect(secrets.get("../etc/passwd")).rejects.toThrow(/secret name/);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
