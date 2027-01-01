# Backup and restore

A service keeps its data in two places: the database (events, read models, state) and the object storage (files). Its secrets
are a third thing to keep, where you keep secrets.

**The database is the one that matters most.** The event log is in it, and read models can be rebuilt from that. State that is
no projection cannot, for example the people of `@forecode/identity`.

## Back up

Database first, then the files. A file is stored before the event that names it, so in this order every file the
database knows is in the copy, unless it was deleted in between.

```sh
pg_dump --format=custom --no-owner --file=notes.dump "$DATABASE_URL"
rclone copy store:notes backup:notes-2027-01-01
```

- Keep the copy somewhere the cluster cannot delete it, and encrypt it: it holds personal data.
- A dump loses what came after it. If an hour is too much, use the continuous archive of your PostgreSQL (with CloudNativePG:
  `barmanObjectStore` and a `ScheduledBackup`).
- Keep the secrets `signing-keys` and `cookie-keys` of an identity too. Without them everybody has to sign in again.

## Restore

Into an empty database, while the service is stopped:

```sh
createdb notes_restored
pg_restore --no-owner --exit-on-error --single-transaction --dbname=notes_restored notes.dump
rclone copy backup:notes-2027-01-01 store:notes
```

Then point the service's secret at the database and start it. There is nothing else to do: the read models and how far they
have read are in the same dump, so they fit the event log.

**Afterwards, think of:**

- **Erased people.** Somebody erased after the backup is there again. Erase them once more before the service is
  reachable, so keep a list of erased IDs outside the database.
- **Other services.** They may have received events that the restored log no longer holds.

## Practise it

A backup nobody has restored is a hope. Restore into a second database from time to time, and compare:

```sql
select count(*), max(position) from fc_event;
```
