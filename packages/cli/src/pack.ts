import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { cp, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

/**
 * How every image is built: no service has a Dockerfile, and one that lies there is not read. The recipe is
 * the same for all; what differs, `forecode pack` finds out inside the build: a Next.js app, or a program in
 * `src/main.ts`, at the root of the repository or in the folder `FOLDER`.
 */
const SKIP = new Set(["node_modules", "dist", ".git", ".next", "out", "storybook-static", ".forecode"]);

/** What starts, relative to the image's folder; node runs the file itself, so it can tell that it is the program. */
const START = ".start";

/** The image of a service whose lockfile lies at the root. `cli`: what npm installs the CLI from. */
export const recipe = (cli: string): string => `# Written by forecode.
FROM node:24-alpine AS build
RUN npm install -g --no-audit --no-fund pnpm@10 '${cli}'
ENV CI=1 NEXT_TELEMETRY_DISABLED=1 npm_config_manage_package_manager_versions=false
WORKDIR /repo
COPY . .
RUN pnpm install --frozen-lockfile
ARG FOLDER=
RUN forecode pack /out --folder "$FOLDER"

FROM node:24-alpine
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=3000 HOSTNAME=0.0.0.0
COPY --from=build /out ./
USER 1000
EXPOSE 3000
CMD ["sh", "-c", "exec node \\"$(cat ${START})\\""]
`;

/** Where `forecode resolve` writes the recipe, for whoever builds the image (the pipeline of forecode cloud). */
export const RECIPE_FILE = "forecode.Dockerfile";

/** What never goes into an image: what is built there, and what is secret or local. */
export const IGNORED = ["**/node_modules", "**/.next", "**/dist", "**/storybook-static", ".git", "**/.forecode", "**/.env*", ""].join("\n");

export async function writeRecipe(dir: string, cli: string): Promise<void> {
  await writeFile(join(dir, RECIPE_FILE), recipe(cli));
  await writeFile(join(dir, `${RECIPE_FILE}.dockerignore`), IGNORED);
}

/** The folders below `dir` that have a file `named` so. */
async function having(dir: string, named: RegExp, at = ""): Promise<string[]> {
  const entries = await readdir(join(dir, at), { withFileTypes: true });
  const here = entries.some((e) => e.isFile() && named.test(e.name)) ? [at] : [];
  const below = await Promise.all(entries.filter((e) => e.isDirectory() && !SKIP.has(e.name)).map((e) => having(dir, named, at ? `${at}/${e.name}` : e.name)));
  return [...here, ...below.flat()].sort();
}

interface Manifest {
  scripts?: Record<string, string>;
  exports?: unknown;
  publishConfig?: { exports?: unknown };
}

const manifest = async (folder: string): Promise<Manifest> =>
  existsSync(join(folder, "package.json")) ? (JSON.parse(await readFile(join(folder, "package.json"), "utf8")) as Manifest) : {};

export type Runs = (command: string, args: string[], cwd: string) => number;

const spawned: Runs = (command, args, cwd) => spawnSync(command, args, { cwd, stdio: "inherit" }).status ?? 1;

/** Builds the service in `folder` of the repository `dir` and puts what it runs with into `out`. */
export async function pack(dir: string, out: string, folder = "", run: Runs = spawned): Promise<void> {
  const step = (args: string[], cwd = dir) => {
    if (run("pnpm", args, cwd) !== 0) throw new Error(`pnpm ${args.join(" ")} failed`);
  };
  if (!existsSync(join(dir, folder))) throw new Error(`No folder ${folder} in the repository`);
  const apps = (await having(dir, /^next\.config\.(ts|js|mjs|mts)$/)).filter((app) => !folder || app === folder);
  const program = existsSync(join(dir, folder, "src/main.ts"));
  if (apps.length > 1 && !program) throw new Error(`More than one Next.js app: ${apps.join(", ")}. Say which one: its folder.`);
  await mkdir(out, { recursive: true });
  const [app] = apps;
  let start: string;
  if (app !== undefined && !program) {
    // Its own build, or the repository's: it may prepare something first.
    if (app && (await manifest(join(dir, app))).scripts?.build) step(["run", "build"], join(dir, app));
    else if ((await manifest(dir)).scripts?.build) step(["run", "build"]);
    else step(["exec", "next", "build", app || "."]);
    const built = join(dir, app, ".next");
    const server = join(built, "standalone", app, "server.js");
    if (!existsSync(server)) throw new Error(`${join(app, "next.config")} needs output: "standalone"${app ? " and outputFileTracingRoot at the root of the repository" : ""}`);
    await cp(join(built, "standalone"), out, { recursive: true, verbatimSymlinks: true });
    await cp(join(built, "static"), join(out, app, ".next/static"), { recursive: true });
    if (existsSync(join(dir, app, "public"))) await cp(join(dir, app, "public"), join(out, app, "public"), { recursive: true });
    start = join(app, "server.js");
  } else if (program && folder) {
    // One of a workspace: with its packages as they are published, and nothing of the others.
    if ((await manifest(dir)).scripts?.build) step(["run", "build"]);
    for (const at of await having(dir, /^package\.json$/)) {
      const found = await manifest(join(dir, at));
      if (found.publishConfig?.exports) await writeFile(join(dir, at, "package.json"), JSON.stringify({ ...found, exports: found.publishConfig.exports }, null, 2));
    }
    step(["--filter", `./${folder}`, "deploy", "--prod", "--legacy", out]);
    start = existsSync(join(out, "dist/main.js")) ? "dist/main.js" : "src/main.ts";
  } else if (program) {
    await cp(dir, out, { recursive: true, verbatimSymlinks: true, filter: (from) => !["node_modules", ".git"].some((name) => from === join(dir, name)) });
    step(["install", "--offline", "--frozen-lockfile", "--prod"], out);
    start = "src/main.ts";
  } else {
    throw new Error(`Nothing to run${folder ? ` in ${folder}` : ""}: neither a Next.js app (next.config.ts) nor src/main.ts`);
  }
  await writeFile(join(out, START), start);
}
