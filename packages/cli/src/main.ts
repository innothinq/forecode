import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { newService } from "./scaffold";

const HELP = `forecode: write the domain, forecode does the rest

  forecode test [--postgres] [vitest args]   run the tests: in memory (fast) or on PostgreSQL in-process
  forecode watch                              tests in memory on every save
  forecode dev [--persist]                    next dev in memory, or database, files and mail kept in .forecode/
  forecode new <name>                         a new service: domain, application, tests, forecode.service.ts
  forecode manifests --image <ref> [--out f]  Kubernetes manifests from forecode.service.ts
  forecode deploy --image <ref> [--apply]     the manifests to kubectl (a dry run without --apply)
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
  const { kubernetesManifests, asList } = await import("@forecode/deploy");
  return asList(kubernetesManifests(service, { image, imagePullSecret: option(args, "--pull-secret") }));
}

export async function main(argv: string[]): Promise<number> {
  const [command, ...args] = argv;
  switch (command) {
    case "test": {
      const adapter = flag(args, "--postgres") ? "pglite" : "memory";
      return run("npx", ["vitest", "run", ...args], { FORECODE_ADAPTER: adapter });
    }
    case "watch":
      return run("npx", ["vitest", ...args], { FORECODE_ADAPTER: "memory" });
    case "dev": {
      const persist = flag(args, "--persist");
      const env: Record<string, string> = { FORECODE_ADAPTER: persist ? "pglite" : "memory" };
      if (persist) {
        env.FORECODE_DATA_DIR = resolve(".forecode");
        await mkdir(env.FORECODE_DATA_DIR, { recursive: true });
      }
      const where = persist ? `PostgreSQL (PGlite), files and mail in ${env.FORECODE_DATA_DIR}` : "in memory, nothing kept";
      console.log(`forecode dev: ${where}; mail is printed here; no Docker needed`);
      return run("npx", ["next", "dev", ...args], env);
    }
    case "new": {
      const name = args[0];
      if (!name) throw new Error("forecode new <name>");
      const dir = await newService(resolve(name), name);
      console.log(`Created ${dir}. Next: cd ${name} && pnpm install && forecode test`);
      return 0;
    }
    case "manifests": {
      const out = option(args, "--out");
      const text = await manifests(args);
      if (out) await writeFile(join(process.cwd(), out), text);
      else process.stdout.write(text);
      return 0;
    }
    case "deploy": {
      const apply = flag(args, "--apply");
      const text = await manifests(args);
      return run("kubectl", ["apply", ...(apply ? [] : ["--dry-run=server"]), "-f", "-"], {}, text);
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
