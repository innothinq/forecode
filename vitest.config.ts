import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const src = (pkg: string) => fileURLToPath(new URL(`./packages/${pkg}/src/index.ts`, import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      "@forecode/core": src("core"),
      "@forecode/memory": src("memory"),
      "@forecode/conformance": src("conformance"),
      "@forecode/runtime": src("runtime"),
      "@forecode/next": src("next"),
      "@forecode/local": src("local"),
      "@forecode/kubernetes": src("kubernetes"),
      "@forecode/api": src("api"),
      "@forecode/identity": src("identity"),
      "@forecode/auth": src("auth"),
    },
  },
  // PGlite starts slowly on CI runners: a restart of the local run takes more than the default 5 s there.
  test: { testTimeout: 20_000, include: ["scripts/*.test.ts", "packages/*/src/**/*.test.ts", "examples/*/test/**/*.test.ts", "prototypes/*/test/**/*.test.ts"] },
});
