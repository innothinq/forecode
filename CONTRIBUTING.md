# Contributing

Thank you for helping. Before a pull request can be merged, its author signs the
[Contributor License Agreement](CLA.md) once, by a comment on the pull request; a bot asks for it.
The CLA lets forecode use contributions in its open-source packages (Apache-2.0) and in its commercial
parts.

```sh
pnpm install
pnpm typecheck && pnpm test     # memory and PostgreSQL (PGlite), no Docker
```

Every port has a conformance suite: a new adapter passes it unchanged.
