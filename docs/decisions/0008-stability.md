# 0008: What version 2.0 promises

**Status:** accepted, since 2.0.0-beta.1

## Context

From 2.0.0 on, a service must be able to take every minor version without a change. That needs an answer to what belongs to
the promise.

## Decision

Every exported name has a level, in [`docs/api.json`](../api.json). A test fails when an export has none.

| Level | For | May change |
| --- | --- | --- |
| stable | whoever writes a service | in a major version |
| adapter | whoever writes an adapter | in a minor version, named in the changelog |
| experimental | whoever wants to try it | in any version, named in the changelog |

These belong to the promise too:

- the form of the event log and the collections in the database: a new version reads what an older one wrote;
- the HTTP routes and the names of the MCP tools made from a function's name, and the `error` codes of the answers;
- the fields of `forecode.service.ts`, the commands of the CLI and their options;
- the names of secrets and environment variables.

These do not: the wording of messages, the exact manifests, and what is not exported.

Something stable that is to go is marked `@deprecated` in a minor version, with what replaces it, and removed in the next
major version at the earliest.

**Experimental for now:** the event bus, calls between services, the runtime API, event versions, reading specs, and
the inner parts of the identity. They are built and tested, but no product has used them in production for long enough.

## Consequences

- An experimental part becomes stable once a product has run with it for four weeks without a breaking change.
- 2.0.0 can come while some parts are still experimental.
