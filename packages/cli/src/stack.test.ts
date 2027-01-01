import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { blocks, install, raise, resolveVersions, stackOf, strayed, versionsIn, vulnerabilitiesIn, withMajors, withRanges, type Pnpm } from "./stack.ts";

const SERVICE = `import { defineService } from "@forecode/core";

export default defineService({
  name: "club",
  routes: ["club.example.org"],
  uses: {},
  // what it is written for: stack: { next: 1 }
  stack: { next: 16, react: 19, "@types/node": 24 }, // majors
});
`;
const MANIFEST = `${JSON.stringify({ name: "club", dependencies: { next: "*", react: "*", "react-dom": "*", lodash: "^4.17.0" }, devDependencies: { "@types/react": "*", "@types/node": "*" } }, null, 2)}\n`;

describe("the stack of an app (ADR 0005)", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "forecode-"));
    await writeFile(join(dir, "forecode.service.ts"), SERVICE);
    await writeFile(join(dir, "package.json"), MANIFEST);
  });
  afterEach(() => rm(dir, { recursive: true, force: true }));

  it("is read as text, before anything is installed", () => {
    expect(stackOf(SERVICE)).toEqual({ next: 16, react: 19, "@types/node": 24 });
    expect(stackOf("export default {}")).toBeUndefined();
    expect(() => stackOf(`x = { stack: { next: "16.1" } }`)).toThrow(/write a name and a major version/);
  });

  it("holds each package to its major version, and those released with it; others keep their range", () => {
    expect(JSON.parse(withRanges(MANIFEST, { next: 16, react: 19, "@types/node": 24 }))).toMatchObject({
      dependencies: { next: "^16.0.0", react: "^19.0.0", "react-dom": "^19.0.0", lodash: "^4.17.0" },
      devDependencies: { "@types/react": "^19.0.0", "@types/node": "^24.0.0" },
    });
    expect(withRanges(`{"dependencies":{"a":"workspace:*","b":"*"}}`, { a: 1, b: 0 })).toContain(`"a": "workspace:*",\n    "b": "0.x"`);
  });

  const audit = (...names: string[]) => JSON.stringify({ advisories: Object.fromEntries(names.map((n, i) => [i, { module_name: n, severity: "high", title: "t", patched_versions: ">=2.0.0" }])) });

  /** A registry where `next` has a fix less than a day old. */
  const registry = (calls: string[][], fixed = true): Pnpm => async (at, args) => {
    calls.push(args);
    const lock = join(at, "pnpm-lock.yaml");
    if (args[0] === "audit") return { code: 1, output: (await readFile(lock, "utf8")).includes("16.5.4") ? audit() : audit("next") };
    const now = fixed && args.includes("--config.minimumReleaseAgeExclude=next");
    if (args.includes("--lockfile-only")) await writeFile(lock, `packages:\n\n  next@${now ? "16.5.4" : "16.5.3"}:\n    resolution: {}\n`);
    return { code: 0, output: "" };
  };

  it("lets a release wait a day, but not one that fixes a vulnerability", async () => {
    const calls: string[][] = [];
    const pinnedBy = async () => ["@next/swc-linux-x64-musl"];
    const resolved = await resolveVersions(dir, { next: 16 }, { pnpm: registry(calls), pinnedBy });
    expect(calls[0]).toContain("--config.minimumReleaseAge=1440");
    expect(calls[0]).not.toContain("--config.minimumReleaseAgeExclude=next");
    expect(calls[3]).toContain("--config.minimumReleaseAgeExclude=@next/swc-linux-x64-musl");
    expect(resolved).toMatchObject({ hurried: ["next"], vulnerabilities: [] });
    expect(versionsIn(resolved.lockfile, { next: 16 })).toEqual(["next@16.5.4"]);
    expect((await resolveVersions(dir, { next: 16 }, { pnpm: registry([]), pinnedBy, comparedTo: "packages:\n\n  next@16.5.2:\n" })).fixes).toEqual(["next"]);
    expect(await resolveVersions(dir, { next: 16 }, { pnpm: registry([], false), pinnedBy })).toMatchObject({ hurried: [], vulnerabilities: [{ name: "next", runs: true }] });
  });

  it("installs without changing package.json, also when installing fails", async () => {
    const fails: Pnpm = async (at, args) => (args.includes("--frozen-lockfile") ? { code: 1, output: "no network" } : args[0] === "audit" ? { code: 0, output: audit() } : registry([])(at, args));
    await expect(install(dir, fails)).rejects.toThrow(/no network/);
    expect(await readFile(join(dir, "package.json"), "utf8")).toBe(MANIFEST);
  });

  it("raises a major version in forecode.service.ts and leaves the rest of it alone", async () => {
    expect(await raise(dir, ["next"], async () => 17)).toEqual([{ name: "next", from: 16, to: 17 }]);
    expect(await readFile(join(dir, "forecode.service.ts"), "utf8")).toContain(`stack: { next: 17, react: 19, "@types/node": 24 }, // majors`);
    expect(await raise(dir, [], async () => 16)).toEqual([]);
    await expect(raise(dir, ["lodash"], async () => 5)).rejects.toThrow(/not in the stack/);
    expect(withMajors(`stack: { "@types/node": 24, node: 1 }`, { node: 2 })).toBe(`stack: { "@types/node": 24, node: 2 }`);
  });

  it("stops on a critical or high vulnerability in what runs, and never takes a failed audit for a clean one", () => {
    const advisory = (module_name: string, severity: string, patched_versions: string) => ({ module_name, severity, title: "t", patched_versions });
    const a = { 1: advisory("a", "critical", "<0.0.0"), 2: advisory("b", "moderate", ">=1.0.1") };
    const tool = { 3: advisory("vitest", "critical", ">=4.1.12") };
    const found = vulnerabilitiesIn(`warning\n${JSON.stringify({ advisories: { ...a, ...tool } })}`, JSON.stringify({ advisories: a }));
    expect(found.map((v) => [v.name, v.fixed, v.runs, blocks(v)])).toEqual([
      ["a", undefined, true, true],
      ["b", ">=1.0.1", true, false],
      ["vitest", ">=4.1.12", false, false],
    ]);
    expect(() => vulnerabilitiesIn("no network", "")).toThrow(/did not take place.*\nno network/s);
    expect(() => vulnerabilitiesIn(`{"error":{"code":"ERR"}}`, "{}")).toThrow(/did not take place/);
  });

  it("finds what was installed in another major version", async () => {
    await expect(strayed(".", { vitest: 1 })).resolves.toEqual([expect.stringMatching(/^vitest is .*, the stack says 1$/)]);
  });
});
