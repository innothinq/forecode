import { describe, expect, it } from "vitest";
import { defineService } from "@forecode/core";
import { asList, kubernetesManifests } from "./manifests.ts";

const service = defineService({
  name: "readings",
  routes: ["readings.example.com", "example.org/readings", "example.org/lesen"],
  redirects: { "www.readings.example.com": "readings.example.com" },
  uses: { database: true, bus: true, mail: true },
  schedules: [{ name: "reanchor", cron: "30 3 * * *", command: ["node", "dist/jobs/reanchor.js"] }],
  secrets: ["readings-accounts"],
});

describe("kubernetes manifests", () => {
  const manifests = kubernetesManifests(service, { image: "ghcr.io/example/readings:1.0.0", imagePullSecret: "ghcr-pull" });
  const kinds = manifests.map((m) => m.kind);
  const deployment = manifests.find((m) => m.kind === "Deployment") as any;
  const container = deployment.spec.template.spec.containers[0];

  it("renders namespace, deployment, service, its gateway, a route per host and redirect, a CronJob per schedule", () => {
    expect(kinds).toEqual(["Namespace", "Deployment", "Service", "Gateway", "HTTPRoute", "HTTPRoute", "HTTPRoute", "CronJob"]);
  });

  it("lets a pod serve on for a moment when it is replaced; a job ends at once", () => {
    expect(container.lifecycle).toEqual({ preStop: { sleep: { seconds: 5 } } });
    const job = manifests.find((m) => m.kind === "CronJob") as any;
    expect(job.spec.jobTemplate.spec.template.spec.containers[0]).not.toHaveProperty("lifecycle");
  });

  it("labels the namespace so the platform lets it reach what it uses, and enforces restricted pods", () => {
    const namespace = manifests.find((m) => m.kind === "Namespace") as any;
    expect(namespace.metadata.labels).toMatchObject({ "platform/postgres": "allowed", "pod-security.kubernetes.io/enforce": "restricted" });
    const plain = kubernetesManifests(defineService({ name: "plain", routes: ["plain.example.com"], uses: {} }), { image: "x", accessLabels: { database: { db: "yes" } } });
    expect((plain[0] as any).metadata.labels).not.toHaveProperty("platform/postgres");
    expect((plain[0] as any).metadata.labels).not.toHaveProperty("db");
  });

  it("gets a certificate for every host by its own gateway", () => {
    const gateway = manifests.find((m) => m.kind === "Gateway") as any;
    expect(gateway.metadata.annotations).toEqual({ "cert-manager.io/cluster-issuer": "letsencrypt-prod" });
    expect(gateway.spec.listeners.map((l: any) => [l.hostname, l.port, l.tls.certificateRefs[0].name])).toEqual([
      ["readings.example.com", 443, "readings-example-com-tls"],
      ["example.org", 443, "example-org-tls"],
      ["www.readings.example.com", 443, "www-readings-example-com-tls"],
    ]);
  });

  it("maps hosts and paths, removing the prefix, and keeps the paths of one host to that host", () => {
    const routes = manifests.filter((m) => m.kind === "HTTPRoute") as any[];
    const byHost = Object.fromEntries(routes.map((r) => [r.spec.hostnames[0], r.spec]));
    expect(byHost["readings.example.com"].rules).toEqual([{ matches: [{ path: { type: "PathPrefix", value: "/" } }], backendRefs: [{ name: "readings", port: 80 }] }]);
    expect(byHost["example.org"].parentRefs).toEqual([{ name: "readings", sectionName: "example-org" }]);
    expect(byHost["example.org"].rules.map((r: any) => [r.matches[0].path.value, r.filters[0].urlRewrite.path.replacePrefixMatch])).toEqual([
      ["/readings", "/"],
      ["/lesen", "/"],
    ]);
    expect(byHost["www.readings.example.com"].rules).toEqual([
      { filters: [{ type: "RequestRedirect", requestRedirect: { hostname: "readings.example.com", scheme: "https", statusCode: 301 } }] },
    ]);
    const kept = kubernetesManifests({ ...service, keepPaths: true }, { image: "x" }).find((m: any) => m.spec?.hostnames?.[0] === "example.org") as any;
    expect(kept.spec.rules[0].filters).toBeUndefined();
  });

  it("connects the ports the service uses to the platform, secrets only by reference", () => {
    const env = Object.fromEntries(container.env.map((e: any) => [e.name, e.value ?? e.valueFrom]));
    expect(env.FORECODE_ADAPTER).toBe("kubernetes");
    expect(env.DATABASE_URL).toEqual({ secretKeyRef: { name: "readings-db", key: "uri" } });
    expect(env.FORECODE_BUS).toEqual({ secretKeyRef: { name: "readings-bus", key: "credentials", optional: true } });
    expect(container.envFrom).toEqual([{ secretRef: { name: "mail" } }, { secretRef: { name: "readings-accounts" } }]);
    expect(JSON.stringify(manifests)).not.toMatch(/password/i);
  });

  it("gives a service that stores files its store by reference, and an address only when the cluster has one", () => {
    const stores = { ...service, uses: { storage: true } };
    const of = (s3Endpoint?: string) => (kubernetesManifests(stores, { image: "x", s3Endpoint }).find((m) => m.kind === "Deployment") as any).spec.template.spec.containers[0];
    expect(of().envFrom).toContainEqual({ secretRef: { name: "readings-s3" } });
    expect(of().env.some((e: any) => e.name === "S3_ENDPOINT")).toBe(false);
    expect(of("http://s3.local").env).toContainEqual({ name: "S3_ENDPOINT", value: "http://s3.local" });
  });

  it("runs hardened and jobs without probes", () => {
    expect(container.securityContext).toMatchObject({ runAsNonRoot: true, readOnlyRootFilesystem: true });
    const job = (manifests.find((m) => m.kind === "CronJob") as any).spec.jobTemplate.spec.template.spec.containers[0];
    expect(job.command).toEqual(["node", "dist/jobs/reanchor.js"]);
    expect(job.readinessProbe).toBeUndefined();
  });

  it("rolls out in seconds without downtime: readiness every second, the new pod before the old one goes", () => {
    expect(container.readinessProbe).toMatchObject({ periodSeconds: 1, failureThreshold: 3 });
    expect(deployment.spec.strategy).toEqual({ type: "RollingUpdate", rollingUpdate: { maxSurge: 1, maxUnavailable: 0 } });
  });

  it("is one document for kubectl and Flux", () => {
    expect(JSON.parse(asList(manifests))).toMatchObject({ kind: "List", items: { length: 8 } });
  });

  it("refuses a name that is no DNS label", () => {
    expect(() => defineService({ name: "Readings_App", routes: ["x.de"], uses: {} })).toThrow(/DNS label/);
  });

  it("refuses routes that are no host or path", () => {
    expect(() => defineService({ name: "a", routes: [], uses: {} })).toThrow(/at least one route/);
    expect(() => defineService({ name: "a", routes: ["https://a.de"], uses: {} })).toThrow(/domain name/);
    expect(() => defineService({ name: "a", routes: ["a.de/x y"], uses: {} })).toThrow(/path/);
    expect(() => defineService({ name: "a", routes: ["a.de"], redirects: { "www.a.de": "A.de" }, uses: {} })).toThrow(/domain name/);
    expect(defineService({ name: "a", routes: ["a.de/x/"], uses: {} }).routes).toEqual(["a.de/x/"]);
  });
});
