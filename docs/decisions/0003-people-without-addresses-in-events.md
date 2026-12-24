# 0003: Events name people by ID, not by address

**Status:** accepted, since 2.0.0-alpha.8

## Context

The identity service writes an event for every change of a person. These events held the person's email address.
An event is never changed, so an address in it could not be erased when the person asked for it.

## Decision

- The events of a person carry their random ID and what changed, never their address.
- The address is in the store (`identity_person`, `identity_link`) alone. `people.erase` deletes it there, with the
  person's open sign-in links, and records `person.erased`.
- After that the history still says what happened, about someone nobody can name.

The store is the source for people, not a projection of the events: it cannot be rebuilt from them. A backup of the
store is therefore the only copy of who is admitted.

## Consequences

- Events written before 2.0.0-alpha.8 still hold addresses. They are not rewritten by an update; whoever runs the
  service decides on it, after a backup.
- A backup holds erased addresses until it expires.
- The addresses in an app's configuration (admins, allowed addresses) are not people's events and are not covered.
