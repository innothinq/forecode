# @forecode/kubernetes

The Kubernetes adapter.

The ports in a cluster, and what the cluster needs to run a service:

- **Database:** PostgreSQL (`DATABASE_URL`), the collections and the append-only event log (enforced by
  triggers).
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

Bus (NATS) and storage (S3) adapters follow.

Part of [forecode](https://github.com/innothinq/forecode): write the domain, forecode does the rest. Apache-2.0.
