import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { cp, mkdtemp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";

/**
 * The versions an app is built with (ADR 0005). `forecode.service.ts` names the major version of each
 * package; the newest minor and patch version is looked up when the app is built, not kept in
 * `package.json` or in a lockfile of the repository.
 */
export type Stack = Record<string, number>;

/** A release waits a day before it is used, so a hijacked package is found first; a fix does not wait. */
const WAIT_MINUTES = 24 * 60;

/** Packages released together with one of the stack: they follow its major version. */
const TOGETHER: Record<string, (name: string) => boolean> = {
  next: (n) => n.startsWith("@next/"),
  react: (n) => ["react-dom", "@types/react", "@types/react-dom"].includes(n),
  storybook: (n) => n.startsWith("@storybook/"),
  vitest: (n) => n.startsWith("@vitest/"),
};

const STACK = /\bstack\s*:\s*\{([^}]*)\}/;
const ENTRY = /^(["']?)((?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*)\1\s*:\s*(\d+)$/;

/** Comments as blanks: every other character keeps its place. */
const withoutComments = (text: string) => text.replace(/\/\*[\s\S]*?\*\/|(?<=^|\s)\/\/.*$/gm, (comment) => comment.replace(/[^\n]/g, " "));

/** The stack of a `forecode.service.ts`, read as text: its imports are not installed yet. */
export function stackOf(service: string): Stack | undefined {
  const found = STACK.exec(withoutComments(service));
  if (!found) return undefined;
  const entries = found[1]!.split(",").map((e) => e.trim()).filter(Boolean);
  return Object.fromEntries(
    entries.map((entry) => {
      const match = ENTRY.exec(entry);
      if (!match) throw new Error(`forecode.service.ts: stack has "${entry}"; write a name and a major version, e.g. next: 16`);
      return [match[2]!, Number(match[3])];
    }),
  );
}

export async function readStack(dir: string): Promise<Stack | undefined> {
  const file = join(dir, "forecode.service.ts");
  return existsSync(file) ? stackOf(await readFile(file, "utf8")) : undefined;
}

/** The major version a package is held to, by its own entry or by the one it is released with. */
export function majorOf(stack: Stack, name: string): number | undefined {
  if (Object.hasOwn(stack, name)) return stack[name];
  const leader = Object.keys(stack).find((of) => TOGETHER[of]?.(name));
  return leader === undefined ? undefined : stack[leader];
}

export const rangeOf = (major: number) => (major === 0 ? "0.x" : `^${major}.0.0`);

const FIELDS = ["dependencies", "devDependencies", "optionalDependencies"] as const;

/** A `package.json` with the ranges of the stack in place of `*`. */
export function withRanges(manifest: string, stack: Stack): string {
  const json = JSON.parse(manifest) as Partial<Record<(typeof FIELDS)[number], Record<string, string>>>;
  for (const field of FIELDS) {
    for (const [name, spec] of Object.entries(json[field] ?? {})) {
      const major = majorOf(stack, name);
      if (major !== undefined && !/^(workspace|catalog|file|link|git|https?):/.test(spec)) json[field]![name] = rangeOf(major);
    }
  }
  return `${JSON.stringify(json, null, 2)}\n`;
}

/** The manifests of a folder and its workspaces, relative to it. */
async function manifestsOf(dir: string): Promise<string[]> {
  const skip = new Set(["node_modules", "dist", ".git", ".next", "out", "storybook-static"]);
  const found: string[] = [];
  const visit = async (at: string): Promise<void> => {
    for (const entry of await readdir(join(dir, at), { withFileTypes: true })) {
      const path = at ? `${at}/${entry.name}` : entry.name;
      if (entry.isDirectory() && !skip.has(entry.name)) await visit(path);
      else if (entry.isFile() && entry.name === "package.json") found.push(path);
    }
  };
  await visit("");
  return found;
}

interface Ran {
  code: number;
  output: string;
}

/** Runs pnpm in `dir`. Its version is ours, not the app's: older ones cannot wait for a release to age. */
export type Pnpm = (dir: string, args: string[]) => Promise<Ran>;

const pnpm: Pnpm = (dir, args) =>
  new Promise((done) => {
    const child = spawn("npx", ["-y", "pnpm@latest-10", "--config.manage-package-manager-versions=false", ...args], {
      cwd: dir,
      env: { ...process.env, CI: "1" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    child.stdout.on("data", (d) => (output += d));
    child.stderr.on("data", (d) => (output += d));
    child.on("error", (error) => done({ code: 127, output: error.message }));
    child.on("close", (code) => done({ code: code ?? 1, output }));
  });

/** What `npm view` says; undefined if the registry does not have it. */
async function view(...args: string[]): Promise<unknown> {
  try {
    const { stdout } = await promisify(execFile)("npm", ["view", ...args, "--json"], { maxBuffer: 64_000_000 });
    return stdout.trim() ? JSON.parse(stdout) : undefined;
  } catch {
    return undefined;
  }
}

export interface Vulnerability {
  name: string;
  severity: "critical" | "high" | "moderate" | "low" | "info";
  title: string;
  /** The versions that fix it; none yet, if missing. */
  fixed?: string;
  /** It runs in the app; otherwise only a tool of the build or the tests has it. */
  runs: boolean;
}

/** What `pnpm audit --json` found. An audit that did not take place is an error, never "nothing found". */
export function vulnerabilitiesIn(all: string, production: string): Vulnerability[] {
  type Advisory = { github_advisory_id?: string; id?: number; module_name: string; severity: Vulnerability["severity"]; title: string; patched_versions?: string };
  const read = (output: string): Advisory[] => {
    let report: { advisories?: Record<string, Advisory> } = {};
    try {
      report = JSON.parse(output.slice(output.indexOf("{")));
    } catch {
      // told below
    }
    if (!report.advisories) throw new Error(`The check for vulnerabilities did not take place.\n${output.trim().slice(0, 1000)}`);
    return Object.values(report.advisories);
  };
  const key = (a: Advisory) => `${a.module_name} ${a.github_advisory_id ?? a.id ?? a.title}`;
  const found = read(all);
  const running = new Set(read(production).map(key));
  return found
    .map((a) => ({ name: a.module_name, severity: a.severity, title: a.title, ...(a.patched_versions && a.patched_versions !== "<0.0.0" ? { fixed: a.patched_versions } : {}), runs: running.has(key(a)) }))
    .sort((a, b) => Number(blocks(b)) - Number(blocks(a)) || a.name.localeCompare(b.name));
}

/** What stops a deployment: a critical or high vulnerability in what runs. */
export const blocks = (v: Vulnerability) => v.runs && (v.severity === "critical" || v.severity === "high");

/** What a release pins to an exact version was released with it (`@next/swc-*`): it does not wait either. */
async function pinnedBy(name: string): Promise<string[]> {
  const deps = ((await view(name, "dependencies", "optionalDependencies")) ?? {}) as Record<string, Record<string, string>>;
  return Object.values(deps).flatMap((d) => Object.entries(d ?? {}).filter(([, spec]) => /^\d/.test(spec)).map(([n]) => n));
}

export interface Resolved {
  lockfile: string;
  /** Packages that did not wait a day, because their release fixes a vulnerability. */
  hurried: string[];
  /** What is known of these versions: no release within the stack fixes it. */
  vulnerabilities: Vulnerability[];
  /** Packages that are vulnerable in the lockfile compared with, and no longer in this one. */
  fixes: string[];
}

/** Looks up the newest versions within the stack for the manifests in `dir`, without touching them. */
export async function resolveVersions(dir: string, stack: Stack, options: { pnpm?: Pnpm; pinnedBy?: (name: string) => Promise<string[]>; comparedTo?: string } = {}): Promise<Resolved> {
  const run = options.pnpm ?? pnpm;
  const work = await mkdtemp(join(tmpdir(), "forecode-versions-"));
  try {
    for (const path of await manifestsOf(dir)) {
      await mkdir(dirname(join(work, path)), { recursive: true });
      await writeFile(join(work, path), withRanges(await readFile(join(dir, path), "utf8"), stack));
    }
    for (const file of ["pnpm-workspace.yaml", ".npmrc"]) if (existsSync(join(dir, file))) await cp(join(dir, file), join(work, file));
    const lock = join(work, "pnpm-lock.yaml");
    const newest = async (hurried: string[]) => {
      await rm(lock, { force: true });
      const exclude = ["@forecode/*", ...hurried].map((name) => `--config.minimumReleaseAgeExclude=${name}`);
      return run(work, ["install", "--lockfile-only", "--no-frozen-lockfile", `--config.minimumReleaseAge=${WAIT_MINUTES}`, ...exclude]);
    };
    const audit = async () => vulnerabilitiesIn((await run(work, ["audit", "--json"])).output, (await run(work, ["audit", "--prod", "--json"])).output);

    let before: Vulnerability[] = [];
    if (options.comparedTo) {
      await writeFile(lock, options.comparedTo);
      before = await audit();
    }
    const first = await newest([]);
    if (first.code !== 0 || !existsSync(lock)) throw new Error(`No versions found for this stack.\n${first.output.trim()}`);
    let lockfile = await readFile(lock, "utf8");
    let vulnerabilities = await audit();
    let hurried: string[] = [];
    const fixable = [...new Set(vulnerabilities.filter((v) => v.fixed).map((v) => v.name))];
    if (fixable.length) {
      const names = [...new Set([...fixable, ...(await Promise.all(fixable.map(options.pinnedBy ?? pinnedBy))).flat()])];
      if ((await newest(names)).code === 0 && existsSync(lock)) {
        const again = await readFile(lock, "utf8");
        const left = again === lockfile ? vulnerabilities : await audit();
        if (left.length < vulnerabilities.length) {
          hurried = fixable.filter((n) => left.filter((v) => v.name === n).length < vulnerabilities.filter((v) => v.name === n).length);
          [lockfile, vulnerabilities] = [again, left];
        }
      }
    }
    const count = (list: Vulnerability[], name: string) => list.filter((v) => v.name === name).length;
    const fixes = [...new Set(before.map((v) => v.name))].filter((name) => count(vulnerabilities, name) < count(before, name));
    return { lockfile, hurried, vulnerabilities, fixes };
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

/** The versions of the stack in a lockfile, to show and to keep with a deployment: `next@16.5.3`. */
export function versionsIn(lockfile: string, stack: Stack): string[] {
  const packages = lockfile.split(/^packages:$/m)[1]?.split(/^snapshots:$/m)[0] ?? "";
  return [...packages.matchAll(/^ {2}'?((?:@[^/\s]+\/)?[^@\s']+)@([^('\s:]+)'?:$/gm)]
    .filter(([, name]) => Object.hasOwn(stack, name!))
    .map(([, name, version]) => `${name}@${version}`)
    .sort();
}

/** Writes the ranges and the lockfile into `dir`: for a copy an image is built from, not for a repository. */
export async function pin(dir: string, stack: Stack, run: Pnpm = pnpm, comparedTo?: string): Promise<Resolved> {
  const resolved = await resolveVersions(dir, stack, { pnpm: run, ...(comparedTo ? { comparedTo } : {}) });
  for (const path of await manifestsOf(dir)) {
    const file = join(dir, path);
    await writeFile(file, withRanges(await readFile(file, "utf8"), stack));
  }
  await writeFile(join(dir, "pnpm-lock.yaml"), resolved.lockfile);
  return resolved;
}

/** Installs the newest versions of the stack; `package.json` stays as it is, the lockfile stays out of Git. */
export async function install(dir: string, run: Pnpm = pnpm): Promise<Resolved> {
  const stack = await readStack(dir);
  if (!stack) throw new Error("forecode.service.ts has no stack, e.g. stack: { next: 16, react: 19 }");
  const manifests = await Promise.all((await manifestsOf(dir)).map(async (path) => ({ file: join(dir, path), text: await readFile(join(dir, path), "utf8") })));
  const restore = () => Promise.all(manifests.map(({ file, text }) => writeFile(file, text)));
  try {
    const resolved = await pin(dir, stack, run);
    const { code, output } = await run(dir, ["install", "--frozen-lockfile"]);
    if (code !== 0) throw new Error(`Installing failed.\n${output.trim()}`);
    return resolved;
  } finally {
    await restore();
  }
}

/** Packages installed in another major version than the stack says: a plain `npm install` does that. */
export async function strayed(dir: string, stack: Stack): Promise<string[]> {
  const found = await Promise.all(
    Object.entries(stack).map(async ([name, major]) => {
      const file = join(dir, "node_modules", name, "package.json");
      if (!existsSync(file)) return [];
      const { version } = JSON.parse(await readFile(file, "utf8")) as { version: string };
      return Number(version.split(".")[0]) === major ? [] : [`${name} is ${version}, the stack says ${major}`];
    }),
  );
  return found.flat();
}

/** The newest major version of a package, as released for everyone. */
export async function newestMajor(name: string): Promise<number> {
  const version = await view(name, "version");
  const major = Number(String(version).split(".")[0]);
  if (version === undefined || !Number.isInteger(major)) throw new Error(`${name}: npm names no version`);
  return major;
}

/** `forecode.service.ts` with other major versions; all else stays as it was written. */
export function withMajors(service: string, majors: Stack): string {
  const plain = withoutComments(service);
  const found = STACK.exec(plain);
  if (!found) return service;
  const end = found.index + found[0].length;
  const changes = Object.entries(majors).flatMap(([name, major]) => {
    const escaped = name.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
    const entry = new RegExp(`(?<=[\\s{,](["']?)${escaped}\\1\\s*:\\s*)\\d+`).exec(plain.slice(found.index, end));
    return entry ? [{ at: found.index + entry.index, length: entry[0].length, major }] : [];
  });
  return changes.sort((a, b) => b.at - a.at).reduce((text, c) => text.slice(0, c.at) + c.major + text.slice(c.at + c.length), service);
}

export interface Raised {
  name: string;
  from: number;
  to: number;
}

/** Raises the named packages of the stack (all, if none is named) to their newest major version. */
export async function raise(dir: string, names: string[], newest: (name: string) => Promise<number> = newestMajor): Promise<Raised[]> {
  const file = join(dir, "forecode.service.ts");
  const stack = await readStack(dir);
  if (!stack) throw new Error("forecode.service.ts has no stack, e.g. stack: { next: 16, react: 19 }");
  const unknown = names.find((n) => !Object.hasOwn(stack, n));
  if (unknown) throw new Error(`${unknown} is not in the stack: ${Object.keys(stack).join(", ")}`);
  const raised = (await Promise.all((names.length ? names : Object.keys(stack)).map(async (name) => ({ name, from: stack[name]!, to: await newest(name) })))).filter((r) => r.to > r.from);
  if (raised.length) await writeFile(file, withMajors(await readFile(file, "utf8"), Object.fromEntries(raised.map((r) => [r.name, r.to]))));
  return raised;
}
