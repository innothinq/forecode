// Builds every package: one tsc run into .build/, then .build/<package>/src → packages/<package>/dist.
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, readdirSync, rmSync } from "node:fs";

rmSync(".build", { recursive: true, force: true });
execFileSync("npx", ["tsc", "-p", "tsconfig.build.json"], { stdio: "inherit" });
for (const name of readdirSync("packages")) {
  const out = `.build/${name}/src`;
  if (!existsSync(out)) continue;
  rmSync(`packages/${name}/dist`, { recursive: true, force: true });
  cpSync(out, `packages/${name}/dist`, { recursive: true });
}
rmSync(".build", { recursive: true, force: true });
console.log("built", readdirSync("packages").filter((n) => existsSync(`packages/${n}/dist`)).join(", "));
