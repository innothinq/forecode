# 0005: The app names major versions, the build takes the newest minor ones

**Status:** accepted, since 2.0.0-alpha.11

## Context

With ranges (0004) an app still gets a fix only when somebody updates its lockfile.

## Decision

- `stack` in `forecode.service.ts` holds the major version of each package. It is read as text, since nothing is
  installed yet, so it is a plain object of names and numbers.
- `package.json` says `*` for these packages; a lockfile is made for each build and not committed.
- `forecode install` and `forecode deploy` look up the newest minor versions. A release waits 24 hours, against
  hijacked packages; one that fixes a known vulnerability, and `@forecode/*`, do not wait.
- `forecode deploy` refuses a critical or high vulnerability in what runs, and an app whose check fails with the
  new versions. An audit that could not take place is an error.
- `forecode upgrade` raises a major version and runs the check. It does not rewrite code.

## Consequences

- Two builds of one commit may differ. The image's label `dev.forecode.stack` says what it has.
- pnpm is used for this, whatever the app uses otherwise; the CLI brings it along.
- A plain `npm install` may bring another major version; `forecode check` says so.
