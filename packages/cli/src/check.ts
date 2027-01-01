import { spawn, execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { checkSpec, isSpecFile, isTestFile, type SpecCheck } from "@forecode/core";
import { readStack, strayed } from "./stack.ts";

/** The spec and tests of a folder: what Git knows of it, so nothing ignored is read. */
export async function specOf(dir: string): Promise<SpecCheck> {
  const { stdout } = await promisify(execFile)("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], { cwd: dir, maxBuffer: 64_000_000 }).catch(async () => ({ stdout: (await walk(dir)).join("\0") }));
  const paths = [...new Set(stdout.split("\0"))].filter((p) => (isSpecFile(p) || isTestFile(p)) && existsSync(join(dir, p)));
  return checkSpec(await Promise.all(paths.map(async (path) => ({ path, text: await readFile(join(dir, path), "utf8") }))));
}

/** In an image build there is no Git. */
async function walk(dir: string): Promise<string[]> {
  const { readdir } = await import("node:fs/promises");
  const out: string[] = [];
  const skip = new Set(["node_modules", "dist", ".git", ".next", "out", "storybook-static"]);
  const visit = async (at: string): Promise<void> => {
    for (const entry of await readdir(join(dir, at), { withFileTypes: true })) {
      if (skip.has(entry.name)) continue;
      const path = at ? `${at}/${entry.name}` : entry.name;
      if (entry.isDirectory()) await visit(path);
      else if (entry.isFile()) out.push(path);
    }
  };
  await visit("");
  return out;
}

/** What to say of a spec, and whether it holds. */
export function tellSpec(check: SpecCheck): { ok: boolean; text: string } {
  const problems = [
    ...check.untested.map((id) => `${id}: no test names it`),
    ...check.unknown.map((id) => `${id}: a test names it, the spec does not have it`),
    ...check.repeated.map((id) => `${id}: given twice`),
  ];
  const count = `${check.requirements.length} requirements, ${check.tested.length} of ${check.tested.length + check.untested.length} criteria tested`;
  return { ok: problems.length === 0, text: [...problems, count].join("\n") };
}

function step(name: string, command: string, args: string[], env: Record<string, string> = {}): Promise<{ name: string; ok: boolean; output: string }> {
  return new Promise((done) => {
    let output = "";
    const child = spawn(command, args, { env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] });
    child.stdout.on("data", (d) => (output += d));
    child.stderr.on("data", (d) => (output += d));
    child.on("error", (error) => done({ name, ok: false, output: error.message }));
    child.on("exit", (code) => done({ name, ok: code === 0, output }));
  });
}

/** Everything that has to hold before a service is delivered, side by side; only what fails is shown. */
export async function check(dir: string): Promise<number> {
  const stack = await readStack(dir);
  const steps = [
    ...(stack ? [strayed(dir, stack).then((wrong) => ({ name: "stack", ok: wrong.length === 0, output: [...wrong, "forecode install brings the right ones"].join("\n") }))] : []),
    ...(existsSync(join(dir, "tsconfig.json")) ? [step("types", "npx", ["tsc", "--noEmit", "-p", dir])] : []),
    step("tests", "npx", ["vitest", "run", "--root", dir], { FORECODE_ADAPTER: "memory" }),
    specOf(dir).then((c) => {
      const { ok, text } = tellSpec(c);
      return { name: "spec", ok, output: text };
    }),
  ];
  const results = await Promise.all(steps);
  for (const { name, ok, output } of results) console.log(ok ? `✓ ${name}` : `✗ ${name}\n${output.trimEnd()}`);
  return results.every((r) => r.ok) ? 0 : 1;
}
