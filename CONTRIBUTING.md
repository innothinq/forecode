# Contributing

Thank you for helping. Before a pull request can be merged, its author signs the
[Contributor License Agreement](CLA.md) once, by a comment on the pull request; a bot asks for it.
The CLA lets forecode use contributions in its open-source packages (Apache-2.0) and in its commercial
parts.

```sh
pnpm install
pnpm check            # lint, typecheck, test, build: memory and PostgreSQL (PGlite), no Docker
pnpm check:changed    # the same, testing only what changed since origin/main
```

The toolchain is native: TypeScript 7 (`tsc`) type-checks and builds, oxlint lints with types
(through tsgolint). Pull requests test what changed; `main` runs everything.

Every port has a conformance suite: a new adapter passes it unchanged.
