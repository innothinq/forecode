// What each package exports, read from its source: values and types, through `export * from`.
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";

function exportsOf(file) {
  const text = readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  const names = new Set();
  for (const m of text.matchAll(/^export (?:declare )?(?:abstract )?(?:async )?(?:const|let|function\*?|class|interface|type|enum) ([A-Za-z_$][\w$]*)/gm)) names.add(m[1]);
  for (const m of text.matchAll(/^export (?:type )?\{([^}]*)\}/gm)) {
    for (const part of m[1].split(",")) {
      const name = part.trim().replace(/^type /, "").split(/ as /).at(-1)?.trim();
      if (name) names.add(name);
    }
  }
  for (const m of text.matchAll(/^export \* from "(\.[^"]+)"/gm)) for (const name of exportsOf(join(dirname(file), m[1]))) names.add(name);
  return names;
}

/** `{ core: ["Actor", …], … }`, sorted; the CLI is a command and exports nothing. */
export function api(root = new URL("../packages/", import.meta.url).pathname) {
  return Object.fromEntries(
    readdirSync(root)
      .filter((name) => name !== "cli")
      .sort()
      .map((name) => [name, [...exportsOf(join(root, name, "src/index.ts"))].sort((a, b) => (a < b ? -1 : 1))]),
  );
}
