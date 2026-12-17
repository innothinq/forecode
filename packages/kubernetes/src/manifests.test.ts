import { describe, expect, it } from "vitest";
import { defineService } from "@forecode/core";
import { asList, kubernetesManifests } from "./manifests.ts";

const service = defineService({
  name: "readings",
  hosts: ["readings.example.com"],
  uses: { database: true, bus: true, mail: true },
  schedules: [{ name: "reanchor", cron: "30 3 * * *", command: ["node", "dist/jobs/reanchor.js"] }],
  secrets: ["readings-accounts"],
});

describe("kubernetes manifests", () => {
  const manifests = kubernetesManifests(service, { image: "ghcr.io/example/readings:1.0.0", imagePullSecret: "ghcr-pull" });
  const kinds = manifests.map((m) => m.kind);
  const deployment = manifests.find((m) => m.kind === "Deployment") as any;
  const container = deployment.spec.template.spec.containers[0];

  it("renders namespace, deployment, service, route and one CronJob per schedule", () => {
    expect(kinds).toEqual(["Namespace", "Deployment", "Service", "HTTPRoute", "CronJob"]);
    const route = manifests.find((m) => m.kind === "HTTPRoute") as any;
    expect(route.spec.parentRefs).toEqual([{ name: "public", namespace: "gateway" }]);
    expect(route.spec.hostnames).toEqual(["readings.example.com"]);
  });

  it("connects the ports the service uses to the platform, secrets only by reference", () => {
    const env = Object.fromEntries(container.env.map((e: any) => [e.name, e.value ?? e.valueFrom]));
    expect(env.FORECODE_ADAPTER).toBe("kubernetes");
    expect(env.DATABASE_URL).toEqual({ secretKeyRef: { name: "readings-db", key: "uri" } });
    expect(env.NATS_URL).toMatch(/^nats:\/\//);
    expect(container.envFrom).toEqual([{ secretRef: { name: "mail" } }, { secretRef: { name: "readings-accounts" } }]);
    expect(JSON.stringify(manifests)).not.toMatch(/password/i);
  });

  it("runs hardened and jobs without probes", () => {
    expect(container.securityContext).toMatchObject({ runAsNonRoot: true, readOnlyRootFilesystem: true });
    const job = (manifests.find((m) => m.kind === "CronJob") as any).spec.jobTemplate.spec.template.spec.containers[0];
    expect(job.command).toEqual(["node", "dist/jobs/reanchor.js"]);
    expect(job.readinessProbe).toBeUndefined();
  });

  it("is one document for kubectl and Flux", () => {
    expect(JSON.parse(asList(manifests))).toMatchObject({ kind: "List", items: { length: 5 } });
  });

  it("refuses a name that is no DNS label", () => {
    expect(() => defineService({ name: "Readings_App", hosts: ["x"], uses: {} })).toThrow(/DNS label/);
  });
});
