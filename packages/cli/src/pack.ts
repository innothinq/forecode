import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { cp, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

/**
 * What an image needs, without a Dockerfile in the repository. The recipe is the same for every service;
 * what differs, `forecode pack` finds out inside the build: a Next.js app, or a program in `src/main.ts`.
 */
const SKIP = new Set(["node_modules", "dist", ".git", ".next", "out", "storybook-static", ".forecode"]);

/** The image of a service with a `stack`, whose lockfile lies beside it. `cli`: what npm installs the CLI from. */
export const recipe = (cli: string): string => `# Written by forecode: the service has no Dockerfile of its own.
FROM node:24-alpine AS build
RUN npm install -g --no-audit --no-fund pnpm@10 '${cli}'
ENV CI=1 NEXT_TELEMETRY_DISABLED=1 npm_config_manage_package_manager_versions=false
WORKDIR /repo
COPY pnpm-lock.yaml ./
RUN pnpm fetch
COPY . .
RUN pnpm install --offline --frozen-lockfile && forecode pack /out

FROM node:24-alpine
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=3000 HOSTNAME=0.0.0.0
COPY --from=build /out ./
USER 1000
EXPOSE 3000
CMD ["node", "start.mjs"]
`;

/** Where `forecode resolve` writes the recipe, for whoever builds the image (the pipeline of forecode cloud). */
export const RECIPE_FILE = "forecode.Dockerfile";

/** What never goes into an image: what is built there, and what is secret or local. */
export const IGNORED = ["**/node_modules", "**/.next", "**/dist", "**/storybook-static", ".git", "**/.forecode", "**/.env*", ""].join("\n");

async function nextApps(dir: string, at = ""): Promise<string[]> {
  const entries = await readdir(join(dir, at), { withFileTypes: true });
  const here = entries.some((e) => e.isFile() && /^next\.config\.(ts|js|mjs|mts)$/.test(e.name)) ? [at] : [];
  const below = await Promise.all(entries.filter((e) => e.isDirectory() && !SKIP.has(e.name)).map((e) => nextApps(dir, at ? `${at}/${e.name}` : e.name)));
  return [...here, ...below.flat()].sort();
}

export type Runs = (command: string, args: string[], cwd: string) => number;

const spawned: Runs = (command, args, cwd) => spawnSync(command, args, { cwd, stdio: "inherit" }).status ?? 1;

/** Builds the service in `dir` and puts what it runs with into `out`, started by `start.mjs`. */
export async function pack(dir: string, out: string, run: Runs = spawned): Promise<void> {
  const step = (args: string[], cwd = dir) => {
    if (run("pnpm", args, cwd) !== 0) throw new Error(`pnpm ${args.join(" ")} failed`);
  };
  const apps = await nextApps(dir);
  if (apps.length > 1) throw new Error(`More than one Next.js app: ${apps.join(", ")}. Add a Dockerfile that says which one runs.`);
  await mkdir(out, { recursive: true });
  const app = apps[0];
  let start: string;
  if (app !== undefined) {
    // The project's own build, when it has one: it may prepare something first.
    const { scripts } = JSON.parse(await readFile(join(dir, "package.json"), "utf8")) as { scripts?: Record<string, string> };
    step(scripts?.build ? ["run", "build"] : ["exec", "next", "build", app || "."]);
    const built = join(dir, app, ".next");
    const server = join(built, "standalone", app, "server.js");
    if (!existsSync(server)) throw new Error(`${join(app, "next.config")} needs output: "standalone"${app ? " and outputFileTracingRoot at the root of the repository" : ""}`);
    await cp(join(built, "standalone"), out, { recursive: true, verbatimSymlinks: true });
    await cp(join(built, "static"), join(out, app, ".next/static"), { recursive: true });
    if (existsSync(join(dir, app, "public"))) await cp(join(dir, app, "public"), join(out, app, "public"), { recursive: true });
    start = `./${app ? `${app}/` : ""}server.js`;
  } else if (existsSync(join(dir, "src/main.ts"))) {
    await cp(dir, out, { recursive: true, verbatimSymlinks: true, filter: (from) => !["node_modules", ".git"].some((name) => from === join(dir, name)) });
    step(["install", "--offline", "--frozen-lockfile", "--prod", "--ignore-scripts"], out);
    start = "./src/main.ts";
  } else {
    throw new Error("Nothing to run: neither a Next.js app (next.config.ts) nor src/main.ts. Add one, or a Dockerfile of your own.");
  }
  await writeFile(join(out, "start.mjs"), `import ${JSON.stringify(start)};\n`);
}
