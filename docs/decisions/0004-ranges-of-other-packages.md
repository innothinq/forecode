# 0004: Packages of others are named by range, not by version

**Status:** accepted

## Context

The published packages named `zod`, `postgres`, `nodemailer`, `jose`, `oidc-provider` and others by one exact
version. When one of them had a vulnerability, an app could take the fix only by an override or after a new
release of forecode.

## Decision

- A published package names packages of others by a caret range (`^4.6.7`). Which version runs is the app's
  matter (0005).
- Before 1.0 a caret stops at the minor version, so such a package gets a wider range (PGlite: `>=0.2.17 <1`).
- Next.js and React are the app's own. No package of forecode depends on them.
- The `@forecode/*` packages stay at one exact version among each other: they are released and tested together.
- The repository's own tools (the root `package.json`) may be exact: they reach no app.

`packages/cli/src/manifests.test.ts` refuses an exact version.

## Consequences

- An app takes a fix within the major version by updating its lockfile, without a release of forecode.
- A fix that exists only in a new major version still needs a release of forecode, or an override.
- An app may run a version forecode was not tested with. Its lockfile keeps that from happening unasked.
