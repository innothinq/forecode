import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

/** The version of forecode a new service starts with. */
export const VERSION = "2.0.0-beta.3";

/** `ACC` for `accounts`: the letters its requirements start with. */
const prefix = (name: string) => name.replace(/[^a-z]/g, "").slice(0, 3).toUpperCase().padEnd(2, "X");

const pascal = (name: string) => name.replace(/(^|-)([a-z])/g, (_, __, c: string) => c.toUpperCase());

/** The files of a new service: the domain first, infrastructure only as a description. */
export function serviceFiles(name: string): Record<string, string> {
  const Type = pascal(name);
  return {
    "package.json": JSON.stringify(
      {
        name,
        private: true,
        type: "module",
        scripts: { check: "forecode check", test: "forecode test", "test:local": "forecode test --local", dev: "forecode dev" },
        dependencies: { "@forecode/core": VERSION, "@forecode/runtime": VERSION, "@forecode/api": VERSION, "@forecode/kubernetes": VERSION },
        devDependencies: { "@forecode/cli": VERSION, "@forecode/local": VERSION, vitest: "*", typescript: "*" },
      },
      null,
      2,
    ) + "\n",
    ".gitignore": "node_modules\npnpm-lock.yaml\n.next\n.forecode\n",
    "forecode.service.ts": `import { defineService } from "@forecode/core";

export default defineService({
  name: "${name}",
  routes: ["${name}.example.com"],
  uses: { database: true },
  // Major versions only: the newest minor versions are taken when the app is built.
  stack: { typescript: 7, vitest: 5 },
});
`,
    "specs/README.md": `# ${Type}

What ${name} does, with IDs that stay. Tests name the criteria they prove; \`forecode check\` finds the ones without.

## ${prefix(name)}-001 Create a ${name}

As a user I want to create a ${name} with a title, so that I find it again.

- ${prefix(name)}-001-AC1: A ${name} has a title; without one it is refused.
`,
    [`src/domain/${name}.ts`]: `import { RuleError, type Model } from "@forecode/core";

export interface ${Type} {
  title: string;
}

export type ${Type}Event = { type: "${name}.created"; payload: { title: string } };

export const ${name.replace(/-/g, "_")}Model: Model<${Type} | undefined, ${Type}Event> = {
  stream: "${name}",
  initial: undefined,
  evolve: (_state, event) => ({ title: event.payload.title }),
};

export function create(state: ${Type} | undefined, title: string): ${Type}Event[] {
  if (state) throw new RuleError("exists", "It exists already.");
  if (!title.trim()) throw new RuleError("title_required", "Please give a title.");
  return [{ type: "${name}.created", payload: { title: title.trim() } }];
}
`,
    [`src/application/${name}.ts`]: `import { execute, load, type Actor, type Ports } from "@forecode/core";
import { create, ${name.replace(/-/g, "_")}Model as model } from "../domain/${name}.ts";

export function ${name.replace(/-/g, "_")}(ports: Ports) {
  return {
    async create(title: string, actor: Actor): Promise<string> {
      const id = ports.ids.next();
      await execute(ports.log, model, id, (s) => create(s, title), { actor, mustExist: false });
      return id;
    },
    get: async (id: string) => (await load(ports.log, model, id)).state,
  };
}
`,
    [`test/${name}.test.ts`]: `import { expect, it } from "vitest";
import { testPorts } from "@forecode/runtime";
import { ${name.replace(/-/g, "_")} } from "../src/application/${name}.ts";

it("${prefix(name)}-001-AC1: a ${name} has a title", async () => {
  const ports = await testPorts();
  const app = ${name.replace(/-/g, "_")}(ports);
  const id = await app.create("First title", { id: "u1", origin: "person" });
  expect(await app.get(id)).toEqual({ title: "First title" });
  await expect(app.create(" ", { id: "u1", origin: "person" })).rejects.toMatchObject({ rule: "title_required" });
  await ports.close();
});
`,
  };
}

export async function newService(dir: string, name: string): Promise<string> {
  if (!/^[a-z]([a-z0-9-]*[a-z0-9])?$/.test(name)) throw new Error(`"${name}": lower case letters, digits and -`);
  if (existsSync(dir)) throw new Error(`${dir} exists already`);
  for (const [file, content] of Object.entries(serviceFiles(name))) {
    await mkdir(dirname(join(dir, file)), { recursive: true });
    await writeFile(join(dir, file), content);
  }
  return dir;
}
