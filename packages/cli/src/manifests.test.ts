import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { serviceFiles } from "./scaffold.ts";

type Manifest = Partial<Record<"dependencies" | "peerDependencies" | "optionalDependencies" | "devDependencies", Record<string, string>>>;

/** Packages of others, held to one version: a fix of theirs would need a release of forecode. */
const pinned = (manifest: Manifest) =>
  [manifest.dependencies, manifest.peerDependencies, manifest.optionalDependencies, manifest.devDependencies]
    .flatMap((deps) => Object.entries(deps ?? {}))
    .filter(([name, range]) => !name.startsWith("@forecode/") && /^[=v\d]/.test(range))
    .map(([name, range]) => `${name}@${range}`);

describe("versions of other packages (ADR 0004)", () => {
  const packages = new URL("../../", import.meta.url);

  it.each(readdirSync(packages))("packages/%s names ranges", (name) => {
    expect(pinned(JSON.parse(readFileSync(new URL(`${name}/package.json`, packages), "utf8")))).toEqual([]);
  });

  it("a new service names ranges", () => {
    expect(pinned(JSON.parse(serviceFiles("accounts")["package.json"]!))).toEqual([]);
  });
});
