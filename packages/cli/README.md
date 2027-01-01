# @forecode/cli

The `forecode` command creates a small TypeScript service, tests it in milliseconds, keeps its dependencies new and
deploys it to Kubernetes. You write the rules of your domain; the command brings the rest.

- **Start with something that works.** A new service has a rule, a use case, a spec and a test that passes.
- **Test without Docker.** In memory on every save, or on a real PostgreSQL that runs inside the test process.
- **No dependency chores.** You name major versions. Each build takes the newest minor versions and refuses known
  critical or high vulnerabilities.
- **One file describes how it runs.** `forecode.service.ts` says what the service needs; the command writes the
  Kubernetes manifests.

> **Alpha.** Commands and files can still change. Install with `@next`.

## Quick start

You need Node 22.18 or later. pnpm is used for installing; the command brings it along.

```sh
npx @forecode/cli@next new notes
cd notes
npx @forecode/cli@next install
npx forecode check
```

```
typescript@7.1.2 vitest@5.1.2
No known vulnerabilities

✓ stack
✓ tests
✓ spec
```

You have:

```
notes/
  forecode.service.ts        what the service needs to run, and its major versions
  specs/README.md            what it does, as numbered criteria
  src/domain/notes.ts        the rules: pure functions
  src/application/notes.ts   the use cases
  test/notes.test.ts         tests that name the criteria they prove
```

From here: change a rule in `src/domain`, keep `npx forecode watch` running, and read
[how it works](https://github.com/innothinq/forecode#how-it-works).

## Commands

| Command | What it does |
| --- | --- |
| [`new <name>`](#quick-start) | creates a service in a new folder |
| [`install`](#versions) | installs the newest versions within your major versions |
| [`audit`](#versions) | lists known vulnerabilities of these versions |
| [`upgrade [package …]`](#versions) | goes to the next major versions |
| [`test [--local]`](#test) | runs the tests, in memory or on PostgreSQL |
| [`watch`](#test) | runs the tests on every save |
| [`check`](#check) | everything that has to hold before a commit |
| [`spec`](#check) | compares the criteria with the tests |
| [`dev [--persist]`](#run-it-locally) | runs a Next.js service on your machine |
| [`manifests --image <ref>`](#deploy) | prints the Kubernetes manifests |
| [`deploy --image <ref>`](#deploy) | checks, builds and deploys |
| [`connect --product <id>`](#forecodedev) | registers the service with forecode.dev; optional |

Run them in the folder of `forecode.service.ts`. Each ends with a code other than 0 when something does not hold, so they
work in CI as they are.

## Test

```sh
npx forecode test                 # in memory
npx forecode test --local         # the same tests on PostgreSQL in-process (PGlite), no Docker
npx forecode test notes           # what follows is passed to Vitest
npx forecode watch
```

`testPorts()` of [`@forecode/runtime`](https://www.npmjs.com/package/@forecode/runtime) gives each test the database, mail
and clock that fit the run, so the same test serves both.

## Check

`forecode check` runs these side by side and shows the output of what fails:

- **stack**: each package is installed in the major version you named
- **types**: `tsc`, if there is a `tsconfig.json`
- **tests**: in memory
- **spec**: each criterion has a test

A criterion in `specs/` has an ID, and a test names it:

```md
- NOT-001-AC1: A note has a title; without one it is refused.
```

```ts
it("NOT-001-AC1: a note has a title", async () => { /* … */ });
```

`forecode spec` fails when a criterion has no test, or a test names a criterion that is gone:

```
NOT-001-AC2: no test names it
1 requirements, 1 of 2 criteria tested
```

## Versions

You name major versions in `forecode.service.ts`, and nothing else:

```ts
export default defineService({
  name: "notes",
  routes: ["notes.example.com"],
  uses: { database: true },
  stack: { next: 16, react: 19, zod: 4, typescript: 7, vitest: 5 },
});
```

`package.json` says `*` for these packages, and there is no lockfile to commit. Packages released together follow along:
`react` also holds `react-dom` and the types of both, `storybook` all of `@storybook/*`. Packages outside the stack keep the
range you give them in `package.json`. Write `stack` as a plain object: it is read before anything is installed.

| You want | Run | What happens |
| --- | --- | --- |
| the newest minor versions | `forecode install` | looks them up and installs them; `package.json` stays as it is |
| to know if they are safe | `forecode audit` | lists known vulnerabilities; fails on a critical or high one in what runs |
| a new major version | `forecode upgrade next` | raises the number, links the migration guide, installs and runs `forecode check`. It does not rewrite your code |
| all new major versions | `forecode upgrade` | the same for the whole stack |

**A release waits 24 hours** before it is used, so that a hijacked package is found first. A release that fixes a known
vulnerability does not wait.

Use `forecode install` instead of `npm install`, which may bring another major version; `forecode check` tells you if it did.

An existing project joins with a `stack` in its `forecode.service.ts` and `pnpm-lock.yaml` in its `.gitignore`. Without a
`stack` a project keeps its own lockfile, and everything else here works the same.

## Run it locally

For a service with Next.js:

```sh
npx forecode dev             # in memory: every start is a fresh one
npx forecode dev --persist   # keeps database, files, mail and secrets in .forecode/
```

Mail is printed in the terminal instead of sent.

## Deploy

```sh
npx forecode deploy --image ghcr.io/you/notes:1.0.0           # a dry run against your cluster
npx forecode deploy --image ghcr.io/you/notes:1.0.0 --apply   # pushes the image and deploys
```

For a service with a `stack`, `deploy` works in a copy of your folder and stops at the first step that fails. What runs then
stays as it is.

1. It looks up the newest versions.
2. It refuses a critical or high vulnerability in what runs.
3. It installs the versions and runs `forecode check` with them.
4. It builds your `Dockerfile` for `linux/amd64`. The copy has a `pnpm-lock.yaml` with the exact versions, and the image names
   them in the label `dev.forecode.stack`.
5. It applies the manifests with `kubectl`.

| Option | Meaning |
| --- | --- |
| `--apply` | push the image and deploy; without it, nothing changes in the cluster |
| `--allow-vulnerable` | deploy in spite of a known vulnerability |
| `--no-build` | roll out an image you built and pushed yourself |
| `--environment <name>` | with the settings of [`forecode connect`](#forecodedev) |
| `--pull-secret <name>` | the secret the cluster pulls the image with |
| `--service <file>` | another path than `./forecode.service.ts` |

You need Docker with buildx, `kubectl`, and a cluster with a Gateway API controller, cert-manager and PostgreSQL; see
[`@forecode/kubernetes`](https://www.npmjs.com/package/@forecode/kubernetes). To see what would be applied:

```sh
npx forecode manifests --image ghcr.io/you/notes:1.0.0 --out notes.json
```

A `Dockerfile` beside `forecode.service.ts` for Next.js with `output: "standalone"`:

```dockerfile
FROM node:24-alpine AS build
RUN npm install -g pnpm@10
WORKDIR /repo
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm build

FROM node:24-alpine
WORKDIR /app
ENV NODE_ENV=production PORT=3000 HOSTNAME=0.0.0.0
COPY --from=build /repo/.next/standalone ./
COPY --from=build /repo/.next/static ./.next/static
USER 1000
CMD ["node", "server.js"]
```

## CI

```yaml
- run: npx @forecode/cli@next install
- run: npx forecode check
- run: npx forecode test --local
- run: npx forecode audit
```

## forecode.dev

The command works without an account. If you use [forecode.dev](https://forecode.dev), a service can register there, so that
the platform shows its functions, events and state:

```sh
FORECODE_TOKEN=… npx forecode connect --product <id> --environment staging
```

`<id>` is the product's ID; the token is a personal one with the write scope (AI & MCP on forecode.dev). The command keeps the
settings in `.forecode/`; `manifests` and `deploy` carry them with `--environment staging`.

| Option | Default |
| --- | --- |
| `--environment` | `staging`; also `production`, `preview` |
| `--cluster` | `kubernetes`; also `forecode`, `aws`, `azure` |
| `--url` | the runtime API under the first route |
| `--platform` | `https://forecode.dev`, or `FORECODE_PLATFORM` |

## When something does not work

| You see | Do this |
| --- | --- |
| `vitest is 5.1.2, the stack says 4` | `npx forecode install` |
| `forecode.service.ts has no stack` | add `stack: { … }`, or go on without `install`, `audit` and `upgrade` |
| `Not deployed: see ✗ above` | `npx forecode upgrade <package>`, if the fix is in a new major version |
| `The check for vulnerabilities did not take place` | the npm registry did not answer: try again |
| `No Dockerfile beside forecode.service.ts` | add one, or build the image yourself and use `--no-build` |

## More

- [forecode](https://github.com/innothinq/forecode): the framework, its ideas and the other packages
- [An example](https://github.com/innothinq/forecode/tree/main/examples/readings) with read models, jobs and events
- [Why versions work like this](https://github.com/innothinq/forecode/blob/main/docs/decisions/0005-newest-versions.md)
- [Report a problem](https://github.com/innothinq/forecode/issues)

Apache-2.0
