import type { ServiceDescriptor } from "@forecode/core";

/** What the cluster offers; the defaults are the conventions of the reference cluster. */
export interface KubernetesTarget {
  image: string;
  gateway?: { name: string; namespace: string };
  /** CloudNativePG: the secret `<service>-db` with the key `uri` is made by the platform. */
  databaseSecretKey?: string;
  natsUrl?: string;
  s3Endpoint?: string;
  /** The platform's secret with `MAIL_URL` (how mail goes out). */
  mailSecret?: string;
  timeZone?: string;
  imagePullSecret?: string;
}

type Manifest = Record<string, unknown>;

export function kubernetesManifests(service: ServiceDescriptor, target: KubernetesTarget): Manifest[] {
  const name = service.name;
  const port = service.port ?? 3000;
  const labels = { "app.kubernetes.io/name": name, "app.kubernetes.io/managed-by": "forecode" };
  const meta = (kind: string) => ({ name: kind ? `${name}-${kind}` : name, namespace: name, labels });

  const env: { name: string; value?: string; valueFrom?: unknown }[] = [
    { name: "FORECODE_ADAPTER", value: "kubernetes" },
    { name: "PORT", value: String(port) },
    ...Object.entries(service.env ?? {}).map(([k, value]) => ({ name: k, value })),
  ];
  if (service.uses.database) {
    env.push({ name: "DATABASE_URL", valueFrom: { secretKeyRef: { name: `${name}-db`, key: target.databaseSecretKey ?? "uri" } } });
  }
  if (service.uses.bus) env.push({ name: "NATS_URL", value: target.natsUrl ?? "nats://nats.nats.svc:4222" });
  if (service.uses.storage) env.push({ name: "S3_ENDPOINT", value: target.s3Endpoint ?? "http://seaweedfs-s3.seaweedfs.svc:8333" });
  const envFrom = [
    ...(service.uses.storage ? [{ secretRef: { name: `${name}-s3` } }] : []),
    ...(service.uses.mail ? [{ secretRef: { name: target.mailSecret ?? "mail" } }] : []),
    ...(service.secrets ?? []).map((secret) => ({ secretRef: { name: secret } })),
  ];
  const container = {
    name,
    image: target.image,
    ports: [{ name: "http", containerPort: port }],
    env,
    ...(envFrom.length ? { envFrom } : {}),
    resources: {
      requests: { cpu: service.resources?.cpu ?? "50m", memory: service.resources?.memory ?? "256Mi" },
      limits: { memory: service.resources?.memory ?? "256Mi" },
    },
    readinessProbe: { httpGet: { path: service.health ?? "/api/health", port: "http" }, periodSeconds: 10 },
    securityContext: { runAsNonRoot: true, allowPrivilegeEscalation: false, readOnlyRootFilesystem: true, capabilities: { drop: ["ALL"] } },
  };
  const podSpec = {
    ...(target.imagePullSecret ? { imagePullSecrets: [{ name: target.imagePullSecret }] } : {}),
    securityContext: { seccompProfile: { type: "RuntimeDefault" } },
  };
  const gateway = target.gateway ?? { name: "public", namespace: "gateway" };

  const manifests: Manifest[] = [
    { apiVersion: "v1", kind: "Namespace", metadata: { name, labels } },
    {
      apiVersion: "apps/v1",
      kind: "Deployment",
      metadata: meta(""),
      spec: {
        replicas: service.replicas ?? 1,
        selector: { matchLabels: { "app.kubernetes.io/name": name } },
        template: { metadata: { labels }, spec: { ...podSpec, containers: [container] } },
      },
    },
    {
      apiVersion: "v1",
      kind: "Service",
      metadata: meta(""),
      spec: { selector: { "app.kubernetes.io/name": name }, ports: [{ name: "http", port: 80, targetPort: "http" }] },
    },
    {
      apiVersion: "gateway.networking.k8s.io/v1",
      kind: "HTTPRoute",
      metadata: meta(""),
      spec: {
        parentRefs: [{ name: gateway.name, namespace: gateway.namespace }],
        hostnames: service.hosts,
        rules: [{ backendRefs: [{ name, port: 80 }] }],
      },
    },
  ];
  for (const job of service.schedules ?? []) {
    manifests.push({
      apiVersion: "batch/v1",
      kind: "CronJob",
      metadata: meta(job.name),
      spec: {
        schedule: job.cron,
        timeZone: target.timeZone ?? "Europe/Berlin",
        concurrencyPolicy: "Forbid",
        jobTemplate: {
          spec: {
            backoffLimit: 1,
            template: {
              metadata: { labels },
              spec: { ...podSpec, restartPolicy: "Never", containers: [{ ...container, name: job.name, command: job.command, readinessProbe: undefined, ports: undefined }] },
            },
          },
        },
      },
    });
  }
  return JSON.parse(JSON.stringify(manifests)) as Manifest[];
}

/** One document kubectl, kustomize and Flux read (JSON is YAML). */
export function asList(manifests: Manifest[]): string {
  return JSON.stringify({ apiVersion: "v1", kind: "List", items: manifests }, null, 2) + "\n";
}
