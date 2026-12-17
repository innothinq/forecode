# @forecode/kubernetes

The Kubernetes adapter.

The ports in a cluster, and what the cluster needs to run a service:

- **Database:** PostgreSQL (`DATABASE_URL`), the collections and the append-only event log (enforced by
  triggers).
- **Mail:** as the secret `mail-url` says (`smtps://…`).
- **Secrets:** the service's Kubernetes secrets, as the environment.
- **Manifests:** `kubernetesManifests(service, { image })` turns `forecode.service.ts` into Namespace,
  Deployment, Service, HTTPRoute (Gateway API) and CronJobs; `forecode deploy` applies them.

Bus (NATS) and storage (S3) adapters follow.

Part of [forecode](https://github.com/innothinq/forecode): write the domain, forecode does the rest. Apache-2.0.
