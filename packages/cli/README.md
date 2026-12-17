# @forecode/cli

forecode: test, run locally and deploy.

```sh
forecode test [--local]           # in memory in milliseconds, or on the local adapter
forecode dev [--persist]          # next dev, nothing to start; --persist keeps .forecode/
forecode new <name>               # a new service: domain, application, tests, forecode.service.ts
forecode manifests --image <ref>  # what the target needs
forecode deploy --image <ref> [--apply]
```

Part of [forecode](https://github.com/innothinq/forecode): write the domain, forecode does the rest. Apache-2.0.
