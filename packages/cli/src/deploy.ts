import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { IGNORED, recipe } from "./pack.ts";
import { VERSION } from "./scaffold.ts";
import { blocks, pin, versionsIn, type Resolved, type Stack } from "./stack.ts";

interface Options {
  dir: string;
  stack: Stack;
  image: string;
  push: boolean;
  allowVulnerable: boolean;
  run: (command: string, args: string[]) => Promise<number>;
  tell: (resolved: Resolved) => void;
}

/**
 * Builds an app's image with the newest versions of its stack, in a copy of its folder. Before anything is
 * installed they are checked for known vulnerabilities, then the app's own check runs on them; if one fails, nothing is built and what runs stays. The image names
 * its versions in the label `dev.forecode.stack`. Without a Dockerfile of its own the service gets forecode's (pack.ts).
 */
export async function deploy({ dir, stack, image, push, allowVulnerable, run, tell }: Options): Promise<number> {
  const work = await mkdtemp(join(tmpdir(), "forecode-deploy-"));
  try {
    const { stdout } = await promisify(execFile)("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], { cwd: dir, maxBuffer: 64_000_000 });
    for (const path of new Set(stdout.split("\0").filter((p) => p && existsSync(join(dir, p))))) {
      await mkdir(dirname(join(work, path)), { recursive: true });
      await cp(join(dir, path), join(work, path));
    }
    const resolved = await pin(work, stack);
    tell(resolved);
    if (resolved.vulnerabilities.some(blocks) && !allowVulnerable) {
      console.error("Not deployed: see ✗ above. forecode upgrade helps if a new major version has the fix; --allow-vulnerable deploys anyway.");
      return 1;
    }
    const pnpm = ["-y", "pnpm@latest-10", "--config.manage-package-manager-versions=false", "--dir", work];
    for (const args of [["install", "--frozen-lockfile"], ["exec", "forecode", "check"]]) {
      const code = await run("npx", [...pnpm, ...args]);
      if (code !== 0) {
        console.error("Not deployed: the app does not hold with these versions. What runs stays as it is.");
        return code;
      }
    }
    await rm(join(work, "node_modules"), { recursive: true, force: true });
    if (!existsSync(join(work, "Dockerfile"))) {
      await writeFile(join(work, "Dockerfile"), recipe(`@forecode/cli@${VERSION}`));
      await writeFile(join(work, ".dockerignore"), IGNORED);
    }
    const label = `dev.forecode.stack=${versionsIn(resolved.lockfile, stack).join(" ")}`;
    return await run("docker", ["buildx", "build", "--platform", "linux/amd64", "--label", label, "--tag", image, ...(push ? ["--push"] : []), work]);
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}
