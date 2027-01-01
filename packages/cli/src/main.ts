import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { connect, loadSettings, saveSettings, type Cluster, type Environment } from "./connect.ts";
import { check, specOf, tellSpec } from "./check.ts";
import { deploy } from "./deploy.ts";
import { newService, VERSION } from "./scaffold.ts";
import { IGNORED, pack, recipe, RECIPE_FILE } from "./pack.ts";
import { blocks, install, pin, raise, readStack, resolveVersions, versionsIn, type Resolved } from "./stack.ts";

const HELP = `forecode: write the domain, forecode does the rest

  forecode test [--local] [vitest args]      run the tests: in memory (fast) or on the local adapter
  forecode watch                              tests in memory on every save
  forecode check                              types, tests and spec, side by side: before a commit, in CI and in the image
  forecode spec                               the criteria of specs/ no test names, and tests of criteria that are gone
  forecode dev [--persist]                    next dev in memory, or kept in .forecode/{db,data,mail,secrets}
  forecode new <name>                         a new service: domain, application, tests, forecode.service.ts
  forecode manifests --image <ref> [--out f]  what the target needs, from forecode.service.ts
  forecode install                            the newest versions within the stack of forecode.service.ts
  forecode audit                              known vulnerabilities of these versions; fails on a critical or
                                              high one in what runs (forecode deploy does this before it builds)
  forecode upgrade [package ...]              the next major versions: raises the stack, installs, checks
  forecode deploy --image <ref> [--apply]     builds the image with the newest versions, then to the target
                                              (kubernetes: kubectl; a dry run without --apply); an app
                                              without a stack, or --no-build: rolls out the image as it is;
                                              --allow-vulnerable: in spite of what forecode audit finds
  forecode connect --product <id> [--environment staging] [--cluster kubernetes] [--platform https://forecode.dev]
                                              registers this service with the platform (token: FORECODE_TOKEN);
                                              manifests --environment <env> then carry its settings
`;

function flag(args: string[], name: string): boolean {
  const i = args.indexOf(name);
  if (i < 0) return false;
  args.splice(i, 1);
  return true;
}

function option(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  if (i < 0) return undefined;
  const [, value] = args.splice(i, 2);
  return value;
}

function run(command: string, args: string[], env: Record<string, string> = {}, input?: string): Promise<number> {
  return new Promise((done) => {
    const child = spawn(command, args, { stdio: [input ? "pipe" : "inherit", "inherit", "inherit"], env: { ...process.env, ...env }, shell: false });
    if (input) child.stdin!.end(input);
    child.on("exit", (code) => done(code ?? 1));
    child.on("error", (error) => {
      console.error(`${command}: ${error.message}`);
      done(127);
    });
  });
}

async function manifests(args: string[]): Promise<string> {
  const image = option(args, "--image");
  if (!image) throw new Error("--image <ref> is required, e.g. ghcr.io/example/readings:1.0.0");
  const file = resolve(option(args, "--service") ?? "forecode.service.ts");
  if (!existsSync(file)) throw new Error(`${file} not found; run this in a service or pass --service`);
  const { default: service } = await import(pathToFileURL(file).href);
  // A connected environment carries the platform's settings (forecode connect).
  const environment = option(args, "--environment");
  const settings = environment ? await loadSettings(dirname(file), environment) : {};
  const { kubernetesManifests, asList } = await import("@forecode/kubernetes");
  return asList(kubernetesManifests({ ...service, env: { ...service.env, ...settings } }, { image, imagePullSecret: option(args, "--pull-secret") }));
}

/** Where a new major version says what code has to change. */
const GUIDES: Record<string, string> = {
  next: "https://nextjs.org/docs/app/guides/upgrading",
  react: "https://react.dev/blog",
  storybook: "https://storybook.js.org/docs/releases/migration-guide",
  vite: "https://vite.dev/guide/migration",
  vitest: "https://vitest.dev/guide/migration",
  zod: "https://zod.dev/v4/changelog",
};

function tell(resolved: Resolved, stack: Record<string, number> | undefined): void {
  console.log(versionsIn(resolved.lockfile, stack ?? {}).join(" "));
  if (resolved.hurried.length) console.log(`Taken at once, as they fix a vulnerability: ${resolved.hurried.join(", ")}`);
  for (const v of resolved.vulnerabilities) {
    console.log(`${blocks(v) ? "✗" : "!"} ${v.severity} ${v.name}: ${v.title} (${v.fixed ? `fixed in ${v.fixed}, not within the stack` : "no fix yet"}${v.runs ? "" : "; build and tests only"})`);
  }
  if (!resolved.vulnerabilities.length) console.log("No known vulnerabilities");
}

export async function main(argv: string[]): Promise<number> {
  const [command, ...args] = argv;
  switch (command) {
    case "test": {
      const adapter = flag(args, "--local") ? "local" : "memory";
      return run("npx", ["vitest", "run", ...args], { FORECODE_ADAPTER: adapter });
    }
    case "check":
      return check(process.cwd());
    case "spec": {
      const { ok, text } = tellSpec(await specOf(process.cwd()));
      console.log(text);
      return ok ? 0 : 1;
    }
    case "watch":
      return run("npx", ["vitest", ...args], { FORECODE_ADAPTER: "memory" });
    case "dev": {
      const persist = flag(args, "--persist");
      const env: Record<string, string> = { FORECODE_ADAPTER: persist ? "local" : "memory" };
      if (persist) {
        env.FORECODE_DATA_DIR = resolve(".forecode");
        await mkdir(env.FORECODE_DATA_DIR, { recursive: true });
      }
      const where = persist ? `kept in ${env.FORECODE_DATA_DIR}/ (db, data, mail, secrets)` : "in memory, nothing kept";
      console.log(`forecode dev: ${where}; mail is printed here; no Docker needed`);
      return run("npx", ["next", "dev", ...args], env);
    }
    case "new": {
      const name = args[0];
      if (!name) throw new Error("forecode new <name>");
      const dir = await newService(resolve(name), name);
      console.log(`Created ${dir}. Next: cd ${name} && npx @forecode/cli install && npx forecode test`);
      return 0;
    }
    case "manifests": {
      const out = option(args, "--out");
      const text = await manifests(args);
      if (out) await writeFile(join(process.cwd(), out), text);
      else process.stdout.write(text);
      return 0;
    }
    case "install": {
      tell(await install(process.cwd()), await readStack(process.cwd()));
      return 0;
    }
    case "resolve": {
      // For the copy an image is built from (the pipeline of forecode cloud): it writes package.json.
      const stack = await readStack(process.cwd());
      const report = option(args, "--report");
      if (!stack) throw new Error("forecode.service.ts has no stack");
      const comparedTo = option(args, "--compared-to");
      const resolved = await pin(process.cwd(), stack, undefined, comparedTo ? await readFile(comparedTo, "utf8") : undefined);
      tell(resolved, stack);
      // Beside them, how to build a service that has no Dockerfile; the ignore file is BuildKit's for that one.
      await writeFile(RECIPE_FILE, recipe(`@forecode/cli@${VERSION}`));
      await writeFile(`${RECIPE_FILE}.dockerignore`, IGNORED);
      const { hurried, vulnerabilities, fixes } = resolved;
      if (report) await writeFile(report, `${JSON.stringify({ versions: versionsIn(resolved.lockfile, stack), hurried, fixes, vulnerabilities: vulnerabilities.map((v) => ({ ...v, blocks: blocks(v) })) }, null, 2)}\n`);
      return 0;
    }
    case "pack": {
      // Inside the image build of a service without a Dockerfile (pack.ts).
      if (!args[0]) throw new Error("forecode pack <folder>: where to put what the service runs with");
      await pack(process.cwd(), resolve(args[0]));
      return 0;
    }
    case "audit": {
      const stack = await readStack(process.cwd());
      if (!stack) throw new Error("forecode.service.ts has no stack, e.g. stack: { next: 16, react: 19 }");
      const resolved = await resolveVersions(process.cwd(), stack);
      tell(resolved, stack);
      return resolved.vulnerabilities.some(blocks) ? 1 : 0;
    }
    case "upgrade": {
      const raised = await raise(process.cwd(), args);
      if (!raised.length) {
        console.log("Every package of the stack is at its newest major version.");
        return 0;
      }
      for (const { name, from, to } of raised) console.log(`${name} ${from} → ${to}${GUIDES[name] ? `: ${GUIDES[name]}` : ""}`);
      tell(await install(process.cwd()), await readStack(process.cwd()));
      const code = await check(process.cwd());
      console.log(code === 0 ? "Everything holds. Commit forecode.service.ts." : "The code needs a change first; forecode.service.ts has the new major versions.");
      return code;
    }
    case "deploy": {
      const apply = flag(args, "--apply");
      const asItIs = flag(args, "--no-build");
      const allowVulnerable = flag(args, "--allow-vulnerable");
      const image = args[args.indexOf("--image") + 1];
      const dir = dirname(resolve(args.includes("--service") ? args[args.indexOf("--service") + 1]! : "forecode.service.ts"));
      const stack = await readStack(dir);
      if (stack && !asItIs) {
        if (!args.includes("--image") || !image) throw new Error("--image <ref> is required, e.g. ghcr.io/example/readings:1.0.0");
        const code = await deploy({ dir, stack, image, push: apply, allowVulnerable, run, tell: (r) => tell(r, stack) });
        if (code !== 0) return code;
      }
      const text = await manifests(args);
      return run("kubectl", ["apply", ...(apply ? [] : ["--dry-run=server"]), "-f", "-"], {}, text);
    }
    case "connect": {
      const product = option(args, "--product");
      if (!product) throw new Error("--product <id> is required: the product's ID on the platform (Hosting shows the command)");
      const token = process.env.FORECODE_TOKEN;
      if (!token) throw new Error("FORECODE_TOKEN is not set: a personal token with the write scope (AI & MCP)");
      const file = resolve(option(args, "--service") ?? "forecode.service.ts");
      if (!existsSync(file)) throw new Error(`${file} not found; run this in a service or pass --service`);
      const { default: service } = await import(pathToFileURL(file).href);
      const environment = (option(args, "--environment") ?? "staging") as Environment;
      const url = option(args, "--url");
      const { id, settings } = await connect({
        service,
        platform: option(args, "--platform") ?? process.env.FORECODE_PLATFORM ?? "https://forecode.dev",
        product,
        environment,
        cluster: (option(args, "--cluster") ?? "kubernetes") as Cluster,
        token,
        ...(url ? { url } : {}),
      });
      const saved = await saveSettings(dirname(file), environment, settings);
      console.log(`Connected ${service.name} (${environment}) as ${id}. Settings in ${saved}:`);
      for (const [key, value] of Object.entries(settings)) console.log(`  ${key}=${value}`);
      console.log(`forecode manifests --environment ${environment} and forecode deploy --environment ${environment} carry them.`);
      return 0;
    }
    default:
      process.stdout.write(HELP);
      return command && command !== "help" && command !== "--help" ? 1 : 0;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (error: Error) => {
      console.error(error.message);
      process.exit(1);
    },
  );
}
