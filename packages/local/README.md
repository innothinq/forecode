# @forecode/local

Runs a forecode service on your laptop with a real PostgreSQL and without Docker. The database runs inside the Node process
([PGlite](https://pglite.dev)) with the same SQL as in the cluster.

```sh
npm install -D @forecode/local@next
npx forecode test --local   # your tests on PostgreSQL
npx forecode dev --persist  # a Next.js service that keeps its data
```

Everything is in one folder you can look into or delete:

```
.forecode/
  db/        the database
  data/      stored objects
  mail/      sent mail as .eml (also printed, with its links)
  secrets/   one file per secret
```

In code, `createPorts({ dataDir: false })` keeps nothing on disk.

## About forecode

[forecode](https://github.com/innothinq/forecode) is a TypeScript framework for small services: write the domain, forecode
does the rest. Start with its [quick start](https://github.com/innothinq/forecode#quick-start). It is in alpha; `@next` installs the
current version. Apache-2.0.
