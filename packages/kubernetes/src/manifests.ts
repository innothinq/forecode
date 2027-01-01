import { hostsOf, parseRoute, type ServiceDescriptor } from "@forecode/core";

/** What the cluster offers; the defaults are the conventions of the reference cluster. */
export interface KubernetesTarget {
  image: string;
  /** The Gateway API class of the cluster's proxy. */
  gatewayClass?: string;
  /** The cert-manager issuer of the certificates (HTTP-01 through the platform's gateway). */
  clusterIssuer?: string;
  /** CloudNativePG: the secret `<service>-db` with the key `uri` is made by the platform. */
  databaseSecretKey?: string;
  /** The cluster's S3 endpoint; else the secret `<service>-s3` names it as `S3_ENDPOINT`, beside the bucket and its keys. */
  s3Endpoint?: string;
  /** The platform's secret with `MAIL_URL` (how mail goes out). */
  mailSecret?: string;
  timeZone?: string;
  imagePullSecret?: string;
  /**
   * Labels the namespace gets for what the service uses, so the platform's network policies let it in.
   * Default: `platform/postgres: allowed` for a database.
   */
  accessLabels?: Partial<Record<keyof ServiceDescriptor["uses"], Record<string, string>>>;
  /** Pod security of the namespace; the pods forecode renders meet `restricted`. */
  podSecurity?: "restricted" | "baseline";
}

const defaultAccessLabels: KubernetesTarget["accessLabels"] = { database: { "platform/postgres": "allowed" } };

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
  // Optional: the service starts before a lead connects it to the bus.
  if (service.uses.bus) env.push({ name: "FORECODE_BUS", valueFrom: { secretKeyRef: { name: `${name}-bus`, key: "credentials", optional: true } } });
  if (service.uses.storage && target.s3Endpoint) env.push({ name: "S3_ENDPOINT", value: target.s3Endpoint });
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
    // Checked every second, so a rollout waits for no probe interval.
    readinessProbe: { httpGet: { path: service.health ?? "/api/health", port: "http" }, periodSeconds: 1, failureThreshold: 3 },
    // Gateways send to a pod a moment longer than it is wanted: it serves on before it is told to stop.
    lifecycle: { preStop: { sleep: { seconds: 5 } } },
    securityContext: { runAsNonRoot: true, allowPrivilegeEscalation: false, readOnlyRootFilesystem: true, capabilities: { drop: ["ALL"] } },
  };
  const podSpec = {
    ...(target.imagePullSecret ? { imagePullSecrets: [{ name: target.imagePullSecret }] } : {}),
    securityContext: { seccompProfile: { type: "RuntimeDefault" } },
  };
  const label = (host: string) => host.replaceAll(".", "-");
  const hosts = hostsOf(service);
  const routes = service.routes.map(parseRoute);

  const manifests: Manifest[] = [
    { apiVersion: "v1", kind: "Namespace", metadata: { name, labels: namespaceLabels(service, target, labels) } },
    {
      apiVersion: "apps/v1",
      kind: "Deployment",
      metadata: meta(""),
      spec: {
        replicas: service.replicas ?? 1,
        // The new pod is ready before the old one goes: no downtime, also with one replica.
        strategy: { type: "RollingUpdate", rollingUpdate: { maxSurge: 1, maxUnavailable: 0 } },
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
    // The service's own gateway: a listener and a certificate per host, issued by cert-manager.
    // The cluster's proxy serves every gateway on the same ports; the platform keeps http → https.
    {
      apiVersion: "gateway.networking.k8s.io/v1",
      kind: "Gateway",
      metadata: { ...meta(""), annotations: { "cert-manager.io/cluster-issuer": target.clusterIssuer ?? "letsencrypt-prod" } },
      spec: {
        gatewayClassName: target.gatewayClass ?? "traefik",
        listeners: hosts.map((host) => ({
          name: label(host),
          protocol: "HTTPS",
          port: 443,
          hostname: host,
          tls: { certificateRefs: [{ name: `${label(host)}-tls` }] },
        })),
      },
    },
  ];
  // A route per host, so the paths of one host never match on another.
  for (const host of new Set(routes.map((r) => r.host))) {
    manifests.push({
      apiVersion: "gateway.networking.k8s.io/v1",
      kind: "HTTPRoute",
      metadata: meta(label(host)),
      spec: {
        parentRefs: [{ name, sectionName: label(host) }],
        hostnames: [host],
        rules: routes
          .filter((r) => r.host === host)
          .map((r) => ({
            matches: [{ path: { type: "PathPrefix", value: r.path } }],
            ...(r.path !== "/" && !service.keepPaths
              ? { filters: [{ type: "URLRewrite", urlRewrite: { path: { type: "ReplacePrefixMatch", replacePrefixMatch: "/" } } }] }
              : {}),
            backendRefs: [{ name, port: 80 }],
          })),
      },
    });
  }
  for (const [from, to] of Object.entries(service.redirects ?? {})) {
    manifests.push({
      apiVersion: "gateway.networking.k8s.io/v1",
      kind: "HTTPRoute",
      metadata: meta(label(from)),
      spec: {
        parentRefs: [{ name, sectionName: label(from) }],
        hostnames: [from],
        rules: [{ filters: [{ type: "RequestRedirect", requestRedirect: { hostname: to, scheme: "https", statusCode: 301 } }] }],
      },
    });
  }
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
              spec: { ...podSpec, restartPolicy: "Never", containers: [{ ...container, name: job.name, command: job.command, readinessProbe: undefined, lifecycle: undefined, ports: undefined }] },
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

function namespaceLabels(service: ServiceDescriptor, target: KubernetesTarget, labels: Record<string, string>): Record<string, string> {
  const access = target.accessLabels ?? defaultAccessLabels ?? {};
  const used = (Object.keys(service.uses) as (keyof ServiceDescriptor["uses"])[]).filter((use) => service.uses[use]);
  return {
    ...labels,
    "pod-security.kubernetes.io/enforce": target.podSecurity ?? "restricted",
    ...Object.assign({}, ...used.map((use) => access[use] ?? {})),
  };
}
