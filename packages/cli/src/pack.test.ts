import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { IGNORED, pack, recipe } from "./pack.ts";

describe("an image without a Dockerfile", () => {
  let dir: string;
  let out: string;
  const file = async (path: string, text = "") => {
    await mkdir(dirname(join(dir, path)), { recursive: true });
    await writeFile(join(dir, path), text);
  };
  beforeEach(async () => {
    const at = await mkdtemp(join(tmpdir(), "forecode-pack-"));
    [dir, out] = [join(at, "repo"), join(at, "out")];
    await file("package.json", "{}");
  });
  afterEach(() => rm(dirname(dir), { recursive: true, force: true }));

  it("has the server of a Next.js app, wherever it lies, with its static and public files", async () => {
    await file("apps/web/next.config.ts");
    await file("node_modules/x/next.config.js");
    await file("apps/web/public/icon.svg", "icon");
    const ran: string[] = [];
    await expect(pack(dir, out, (_, args) => (ran.push(args.join(" ")), 0))).rejects.toThrow('needs output: "standalone"');
    expect(ran).toEqual(["exec next build apps/web"]);
    await file("package.json", '{"scripts":{"build":"next build apps/web"}}');
    await file("apps/web/.next/standalone/apps/web/server.js", "server");
    await file("apps/web/.next/static/a.js", "a");
    await pack(dir, out, (_, args) => (ran.push(args.join(" ")), 0));
    expect(ran.at(-1)).toBe("run build");
    expect(await readFile(join(out, "start.mjs"), "utf8")).toBe('import "./apps/web/server.js";\n');
    for (const path of ["apps/web/server.js", "apps/web/.next/static/a.js", "apps/web/public/icon.svg"]) expect(existsSync(join(out, path))).toBe(true);
  });

  it("has a program in src/main.ts with what it needs to run, and nothing of the build", async () => {
    await file("src/main.ts", "main");
    await file("node_modules/vitest/index.js");
    const ran: [string, string][] = [];
    await pack(dir, out, (_, args, cwd) => (ran.push([args.join(" "), cwd]), 0));
    expect(ran).toEqual([["install --offline --frozen-lockfile --prod --ignore-scripts", out]]);
    expect(await readFile(join(out, "start.mjs"), "utf8")).toBe('import "./src/main.ts";\n');
    expect(existsSync(join(out, "node_modules"))).toBe(false);
  });

  it("says what is missing, and stops when the build fails", async () => {
    await expect(pack(dir, out, () => 0)).rejects.toThrow(/neither a Next.js app/);
    await file("a/next.config.ts");
    await expect(pack(dir, out, () => 1)).rejects.toThrow("pnpm exec next build a failed");
    await file("b/next.config.mjs");
    await expect(pack(dir, out, () => 0)).rejects.toThrow("More than one Next.js app: a, b");
  });

  it("runs as nobody in particular, and leaves secrets and history out", () => {
    expect(recipe("@forecode/cli@2.0.0")).toMatch(/USER 1000\n[\s\S]*CMD \["node", "start.mjs"\]/);
    expect(IGNORED.split("\n")).toEqual(expect.arrayContaining([".git", "**/.env*", "**/.forecode"]));
  });
});
