# @forecode/kubernetes

Runs a forecode service in a Kubernetes cluster: the ports on PostgreSQL, NATS and SMTP, and the manifests to deploy it.

```sh
npm install @forecode/kubernetes
npx forecode manifests --image ghcr.io/you/notes:1.0.0       # look at them
npx forecode deploy --image ghcr.io/you/notes:1.0.0 --apply  # deploy with kubectl
```

They come from `forecode.service.ts`:

```ts
import { defineService } from "@forecode/core";

export default defineService({
  name: "notes",
  routes: ["notes.example.com"],
  uses: { database: true },
});
```

**The cluster needs** a Gateway API controller, cert-manager for the certificates, and a PostgreSQL. Its address is in
the secret `<service>-db` under the key `uri`, in the service's namespace. **You bring** the image.

## What it does

- **Database:** PostgreSQL (`DATABASE_URL`), the collections and the append-only event log (enforced by
  triggers).
- **Files:** any store that speaks S3, such as SeaweedFS, MinIO or AWS. With `uses: { storage: true }` the service gets the
  secret `<service>-s3`: `S3_ENDPOINT`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, and `S3_REGION` if the store
  wants one. The bucket exists already. Without these, storing fails.
- **Mail:** as the secret `mail-url` says (`smtps://…`).
- **Secrets:** the service's Kubernetes secrets, as the environment.
- **Manifests:** `kubernetesManifests(service, { image })` turns `forecode.service.ts` into Namespace,
  Deployment, Service, the service's own Gateway (a listener and a cert-manager certificate per
  host), an HTTPRoute per host and redirect, and CronJobs; `forecode deploy` applies them. The
  namespace is labelled for what the service uses (`accessLabels`, by default
  `platform/postgres: allowed` for a database) so the platform's network policies let it in, and
  enforces `restricted` pod security.
- **Routes:** `routes: ["accounts.example.com", "example.org/accounts"]`, `redirects: { "www.example.org": "example.org" }`;
  TLS always, the prefix of a path removed unless `keepPaths` (docs/decisions/0001).

**Bus:** the workspace's NATS JetStream on forecode.dev. Declare `events.publishes` and `events.subscribes`
in `forecode.service.ts`; a lead connects the service there, which gives it `FORECODE_BUS`. Without it
publishing fails. Messages come at least once and may overtake each other when one is tried again.
Send events out of the event log with `relay` of `@forecode/core`.

**Backup:** [what to keep and how to restore it](https://github.com/innothinq/forecode/blob/main/docs/backup.md).

## About forecode

[forecode](https://github.com/innothinq/forecode) is a TypeScript framework for small services: write the domain, forecode
does the rest. Start with its [quick start](https://github.com/innothinq/forecode#quick-start). It is in alpha. Apache-2.0.
