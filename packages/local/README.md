# @forecode/local

The local adapter: the cluster on a laptop, with nothing to start.

PostgreSQL in-process (PGlite, the same SQL as `@forecode/kubernetes`), storage, mail and secrets as
folders. `forecode dev --persist` keeps everything in `.forecode/`:

```
.forecode/
  db/        the database
  data/      stored objects
  mail/      sent mail as .eml (and printed with its links)
  secrets/   one file per secret
```

`createPorts({ dataDir: false })` keeps nothing on disk (tests: `forecode test --local`).

Part of [forecode](https://github.com/innothinq/forecode): write the domain, forecode does the rest. Apache-2.0.
