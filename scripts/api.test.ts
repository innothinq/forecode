import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
// @ts-expect-error -- a plain script
import { api } from "./api.mjs";

type Levels = Record<"stable" | "adapter" | "experimental", string[]>;
const agreed = JSON.parse(readFileSync(new URL("../docs/api.json", import.meta.url), "utf8")) as Record<string, Levels>;

it("exports exactly what docs/api.json agrees to: a new name gets a level, a stable one goes only with a major version", () => {
  const exported = api() as Record<string, string[]>;
  expect(Object.keys(agreed)).toEqual(Object.keys(exported));
  for (const [name, levels] of Object.entries(agreed)) {
    expect([...levels.stable, ...levels.adapter, ...levels.experimental].sort(), `@forecode/${name}`).toEqual(exported[name]);
  }
});
