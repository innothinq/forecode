# 0002 The runtime API: what the platform may see of a service and do in it

Status: accepted, 2026-12-19.

## Context

The platform that runs a service (forecode.dev, its services group) shows it live: its functions,
event log, read models, logs and metrics, and lets a team invoke a function or move a read model to
another version. A service may run on forecode's cloud, a team's Kubernetes, AWS or Azure; the platform
must reach all of them the same way, without database credentials or cluster access per deployment.

## Decision

1. **Every service can serve `/_forecode/runtime/<operation>`** (`@forecode/runtime`, `runtime(…)`):
   `describe`, `events`, `rows`, `invoke`, `migrate`, `logs`, POST with JSON. The functions come from
   the API's contract; the service names its read models, sources and roles.
2. **One token per call, signed by the platform** (Ed25519): audience the deployment
   (`FORECODE_DEPLOYMENT`), the operation, the person or AI, one minute, a unique ID accepted once. The
   service checks it against the platform's public keys (`FORECODE_PLATFORM`), fetched again for an
   unknown key ID. Without both settings the runtime API is off.
3. **Invocations run as the person or AI the platform names**, through the same function as HTTP and
   MCP, so the domain's rules and events are the same; a refusal is told apart from a failure.
4. **Read models have versions.** Each version is a projection with the read model's name, so its
   checkpoint carries over; a step may ship snapshot migrations (`up`, `down`). A migration runs them
   when every step it crosses has them, else it rebuilds the read model at the target from the log.
   The active version is kept per deployment (`fc_read_model`); the service runs it.
5. **The ports grow two inspections**: `EventLog.readBack` (newest first, by type or stream) and
   `Collection.scan` / `count` (every item in key order). They are for the runtime API and migrations,
   not for the domain, which still finds by declared fields.

## Consequences

- Logs and metrics are the process's own (the newest 500 lines, the last 1000 durations per function);
  with several replicas each answers for itself. Loki and Prometheus stay the place for history.
- A snapshot step reads all items before it writes; very large read models are better rebuilt.
- Adapters implement `readBack`, `scan` and `count`; the conformance suite checks them.
