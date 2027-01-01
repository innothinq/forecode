import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { pack, RECIPE_FILE, writeRecipe, type Runs } from "./pack.ts";

describe("an image", () => {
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

  const all =
    (ran: [string, string][]): Runs =>
    (_, args, cwd) => (ran.push([args.join(" "), cwd]), 0);
  const start = () => readFile(join(out, ".start"), "utf8");

  it("has the server of a Next.js app, wherever it lies, with its static and public files", async () => {
    await file("apps/web/next.config.ts");
    await file("node_modules/x/next.config.js");
    await file("apps/web/public/icon.svg", "icon");
    const ran: [string, string][] = [];
    await expect(pack(dir, out, "", all(ran))).rejects.toThrow('needs output: "standalone"');
    expect(ran).toEqual([["exec next build apps/web", dir]]);
    await file("package.json", '{"scripts":{"build":"next build apps/web"}}');
    await file("apps/web/.next/standalone/apps/web/server.js", "server");
    await file("apps/web/.next/static/a.js", "a");
    await pack(dir, out, "", all(ran));
    expect(ran.at(-1)).toEqual(["run build", dir]);
    expect(await start()).toBe("apps/web/server.js");
    for (const path of ["apps/web/server.js", "apps/web/.next/static/a.js", "apps/web/public/icon.svg"]) expect(existsSync(join(out, path))).toBe(true);
    await file("apps/web/package.json", '{"scripts":{"build":"next build"}}');
    await pack(dir, out, "apps/web", all(ran));
    expect(ran.at(-1)).toEqual(["run build", join(dir, "apps/web")]);
  });

  it("has a program in src/main.ts with what it needs to run, and nothing of the build", async () => {
    await file("src/main.ts", "main");
    await file("node_modules/vitest/index.js");
    const ran: [string, string][] = [];
    await pack(dir, out, "", all(ran));
    expect(ran).toEqual([["install --offline --frozen-lockfile --prod", out]]);
    expect(await start()).toBe("src/main.ts");
    expect(existsSync(join(out, "node_modules"))).toBe(false);
  });

  it("has one service of a workspace, with the workspace's packages as they are published", async () => {
    await file("package.json", '{"scripts":{"build":"build"}}');
    await file("packages/identity/src/main.ts", "main");
    await file("packages/core/package.json", '{"exports":"./src/index.ts","publishConfig":{"exports":"./dist/index.js"}}');
    const ran: [string, string][] = [];
    await pack(dir, out, "packages/identity", all(ran));
    expect(ran.map(([args]) => args)).toEqual(["run build", `--filter ./packages/identity deploy --prod --legacy ${out}`]);
    expect(JSON.parse(await readFile(join(dir, "packages/core/package.json"), "utf8"))).toMatchObject({ exports: "./dist/index.js" });
    expect(await start()).toBe("src/main.ts");
  });

  it("says what is missing, and stops when the build fails", async () => {
    await expect(pack(dir, out, "", () => 0)).rejects.toThrow(/neither a Next.js app/);
    await expect(pack(dir, out, "gone", () => 0)).rejects.toThrow("No folder gone");
    await file("a/next.config.ts");
    await expect(pack(dir, out, "", () => 1)).rejects.toThrow("pnpm exec next build a failed");
    await file("b/next.config.mjs");
    await expect(pack(dir, out, "", () => 0)).rejects.toThrow("More than one Next.js app: a, b");
  });

  it("runs as nobody in particular, leaves secrets and history out, and never reads a Dockerfile", async () => {
    await file("Dockerfile", "FROM mine");
    await writeRecipe(dir, "@forecode/cli@2.0.0");
    const written = await readFile(join(dir, RECIPE_FILE), "utf8");
    expect(written).toMatch(/USER 1000\n[\s\S]*CMD \["sh", "-c", "exec node/);
    expect(written).not.toContain("FROM mine");
    expect((await readFile(join(dir, `${RECIPE_FILE}.dockerignore`), "utf8")).split("\n")).toEqual(expect.arrayContaining([".git", "**/.env*", "**/.forecode"]));
  });
});
