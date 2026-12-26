# @forecode/cli

The `forecode` command: create a service, test it, run it and deploy it.

```sh
npx @forecode/cli@next new notes
cd notes
npm install
npx forecode test
```

In a project that exists: `npm install -D @forecode/cli@next vitest`. Node 22.18 or later.

| Command | Does |
| --- | --- |
| `forecode new <name>` | creates a service with domain, use case, test and spec |
| `forecode test [--local]` | runs the tests in memory; `--local` on PostgreSQL in-process, without Docker |
| `forecode watch` | runs the tests on every save |
| `forecode check` | types (with a `tsconfig.json`), tests and spec, before a commit or in CI |
| `forecode spec` | lists criteria without a test and tests of criteria that are gone |
| `forecode dev [--persist]` | runs `next dev` in memory; `--persist` keeps the data in `.forecode/`. For services with Next.js |
| `forecode manifests --image <ref>` | prints the Kubernetes manifests of `forecode.service.ts`; `--out <file>` writes them |
| `forecode deploy --image <ref>` | a dry run with `kubectl` against your cluster; `--apply` deploys |
| `forecode connect --product <id>` | registers the service with [forecode.dev](https://forecode.dev) (optional; needs `FORECODE_TOKEN`) |

## Specs and tests

A criterion in `specs/` has an ID, and a test names it:

```md
- NOT-001-AC1: A note has a title; without one it is refused.
```

```ts
it("NOT-001-AC1: a note has a title", async () => { /* … */ });
```

`forecode spec` fails when a criterion has no test, or a test names a criterion that is gone.

## About forecode

[forecode](https://github.com/innothinq/forecode) is a TypeScript framework for small services: write the domain, forecode
does the rest. Start with its [quick start](https://github.com/innothinq/forecode#quick-start). It is in alpha; `@next` installs the
current version. Apache-2.0.
