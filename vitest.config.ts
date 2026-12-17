import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const src = (pkg: string) => fileURLToPath(new URL(`./packages/${pkg}/src/index.ts`, import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      "@forecode/core": src("core"),
      "@forecode/memory": src("memory"),
      "@forecode/postgres": src("postgres"),
      "@forecode/conformance": src("conformance"),
      "@forecode/runtime": src("runtime"),
      "@forecode/next": src("next"),
      "@forecode/deploy": src("deploy"),
      "@forecode/local": src("local"),
      "@forecode/api": src("api"),
      "@forecode/identity": src("identity"),
      "@forecode/mail": src("mail"),
      "@forecode/auth": src("auth"),
    },
  },
  test: { include: ["packages/*/src/**/*.test.ts", "examples/*/test/**/*.test.ts"] },
});
