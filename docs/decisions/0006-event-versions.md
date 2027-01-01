# 0006: Events of an earlier form are read in the newest one

**Status:** accepted, since 2.0.0-beta.1 (experimental)

## Context

An event is never changed, and a service reads its first events for as long as it lives. Their form changes: a field gets
another name, a new one is needed. Every stored event carries a `schemaVersion`, but nothing used it, so each
aggregate and each projection had to know all forms there ever were.

## Decision

- A service names the later versions of an event type once, each as a step from the one before:
  `versionedLog(ports.log, { "reading.created": { 2: (p) => ({ title: p.name }) } })`.
- This log is what the service uses. Reading turns an event into the newest form on the way, for aggregates, projections
  and `relay` alike. What is stored stays as it was.
- Appending writes the newest version by itself. An event that says it is of an older one is refused.
- An event of a version the service does not know is an error, not a guess.

## Consequences

- The domain knows one form of each event.
- A release that raises a version cannot simply be taken back: the release before refuses the events written since. While
  both run during a rollout, the old one answers with an error where it meets a new event. Problems are fixed by a newer
  release, not by going back.
- Another type, or one event that becomes two, is not a step. Keep the old type and handle it.
- The steps stay as long as the events do. Delete none.

## Alternatives

- **Rewriting the stored events:** the history would no longer be what happened, and the database forbids it.
- **Handling the version in each `evolve` and projection:** the same code several times, and one forgotten place reads wrong.
