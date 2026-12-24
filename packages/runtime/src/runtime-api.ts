import { z } from "zod";
import { ForbiddenError, NotFoundError, RuleError, type Ports, type ServiceDescriptor } from "@forecode/core";
import { contract, type Api, type Operation, type ServeOptions } from "@forecode/api";
import { hasSnapshot, migrateReadModel, MigrationError, versionOf, type ReadModel } from "./read-models.ts";
import { platformKeys, tokenCheck, type RuntimeKeys } from "./tokens.ts";

/**
 * The runtime API (`/_forecode/runtime/<operation>`): what the platform that runs a service may see of
 * it and do in it, called with one signed token per call (forecode.dev ADR-0006). The service writes
 * nothing for it but where its read models and sources are.
 *
 * | Operation | Answers |
 * | --- | --- |
 * | `describe` | functions, read models with versions, integration events and counts, roles, frontend, metrics |
 * | `events` | the event log, newest first, by type or stream |
 * | `rows` | a read model's items, page by page |
 * | `invoke` | a function, as the person or AI the platform names |
 * | `migrate` | a read model to another version |
 * | `logs` | the recent logs, newest first, by level |
 */

export const LOG_LEVELS = ["debug", "info", "warn", "error"] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];

export interface RuntimeOptions {
  service: ServiceDescriptor;
  api: Api;
  ports: Ports;
  readModels?: ReadModel[];
  /** The file of each part of the API (`readings: "src/application/readings.ts"`); `src/api.ts` unless named. */
  sources?: Record<string, string>;
  /** The roles of the app and what each may do (`host: ["readings.create"]`). */
  roles?: Record<string, string[]>;
  /** The web frontend the service serves, if any. */
  frontend?: { routes: string[]; project?: string; preview?: string };
  /** `FORECODE_REVISION`: the commit the image was built from. */
  revision?: string;
  /** `FORECODE_DEPLOYMENT`: the deployment's ID on the platform, the audience of its tokens. Without it the runtime API is off. */
  deployment?: string;
  /** `FORECODE_PLATFORM`: the platform that may call (`https://forecode.dev`), where its keys are. */
  platform?: string;
  /** The platform's keys; from `platform` unless given (tests). */
  keys?: () => Promise<RuntimeKeys>;
  now?: () => Date;
}

export interface RuntimeLog {
  at: string;
  level: LogLevel;
  message: string;
  operation?: string;
}

export interface Runtime {
  /** The handler of `/_forecode/runtime/<operation>` (POST, JSON). */
  handle(request: Request): Promise<Response>;
  /** Pass to `handler(api, { observe })` and `mcp(api, { observe })`: the metrics of every function. */
  observe: NonNullable<ServeOptions["observe"]>;
  /** Keeps a line of the service's log for the logs view (the newest 500). */
  log(level: LogLevel, message: string, operation?: string): void;
}

const KEPT_LOGS = 500;
const KEPT_DURATIONS = 1000;

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const fail = (status: number, message: string) => json(status, { error: message });

/** The name of a function as the platform shows it: `readings.create`. */
const nameOf = (op: Pick<Operation, "service" | "name">) => `${op.service}.${op.name}`;

/** The fields of a function's input, from its JSON schema. */
interface Described {
  type?: string | string[];
  anyOf?: Described[];
  oneOf?: Described[];
}

/** `string | null` for a nullable field, which JSON Schema gives as alternatives. */
const typesOf = (p: Described): string[] => [...new Set(p.type ? [p.type].flat() : ((p.anyOf ?? p.oneOf)?.flatMap(typesOf) ?? ["unknown"]))];

function fieldsOf(schema: Record<string, unknown>): { name: string; type: string; optional: boolean }[] {
  const properties = (schema.properties ?? {}) as Record<string, Described>;
  const required = new Set((schema.required ?? []) as string[]);
  return Object.entries(properties).map(([name, p]) => ({
    name,
    type: typesOf(p).join(" | "),
    optional: !required.has(name),
  }));
}

const inputs = {
  describe: z.object({}),
  events: z.object({ after: z.number().int().optional(), limit: z.number().int().min(1).max(200).default(50), type: z.string().optional(), stream: z.string().optional() }),
  rows: z.object({ readModel: z.string(), after: z.string().optional(), limit: z.number().int().min(1).max(200).default(20) }),
  invoke: z.object({ function: z.string(), input: z.record(z.string(), z.unknown()).default({}) }),
  migrate: z.object({ readModel: z.string(), to: z.number().int() }),
  logs: z.object({ level: z.enum(LOG_LEVELS).optional(), limit: z.number().int().min(1).max(500).default(50) }),
};
type RuntimeOperation = keyof typeof inputs;

/** The runtime API of a service; off (every call 404) until the deployment and the platform are known. */
export function runtime(options: RuntimeOptions): Runtime {
  const env = process.env;
  const deployment = options.deployment ?? env.FORECODE_DEPLOYMENT;
  const platform = options.platform ?? env.FORECODE_PLATFORM;
  const revision = options.revision ?? env.FORECODE_REVISION ?? "unknown";
  const now = options.now ?? (() => new Date());
  const keys = options.keys ?? (platform ? platformKeys(platform) : undefined);
  const check = deployment && keys ? tokenCheck({ audience: deployment, keys, now }) : undefined;
  const { ports, api } = options;
  const operations = contract(api);
  const readModels = options.readModels ?? [];

  const logs: RuntimeLog[] = [];
  const log: Runtime["log"] = (level, message, operation) => {
    logs.push({ at: now().toISOString(), level, message, ...(operation ? { operation } : {}) });
    if (logs.length > KEPT_LOGS) logs.shift();
  };

  const metrics = new Map<string, { calls: number; failed: number; durations: number[] }>();
  const observe: Runtime["observe"] = ({ operation, ms, failed }) => {
    const m = metrics.get(nameOf(operation)) ?? { calls: 0, failed: 0, durations: [] };
    m.calls++;
    if (failed) m.failed++;
    m.durations.push(ms);
    if (m.durations.length > KEPT_DURATIONS) m.durations.shift();
    metrics.set(nameOf(operation), m);
  };
  const p95 = (durations: number[]) => {
    const sorted = [...durations].sort((a, b) => a - b);
    return Math.round(sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1)] ?? 0);
  };

  // How often each event type occurred, counted on from where the last describe stopped.
  const counts: Record<string, number> = {};
  let counted = 0;
  async function countEvents() {
    for (;;) {
      const events = await ports.log.readAll({ after: counted, limit: 1000 });
      if (events.length === 0) return counts;
      for (const e of events) counts[e.type] = (counts[e.type] ?? 0) + 1;
      counted = events.at(-1)!.position;
    }
  }

  const readModel = (name: string) => {
    const model = readModels.find((m) => m.name === name);
    if (!model) throw new NotFoundError(`read model ${name} not found`);
    return model;
  };

  async function answer(op: RuntimeOperation, raw: unknown, caller: { id: string; origin: "person" | "ai" | "service" }): Promise<unknown> {
    switch (op) {
      case "describe":
        return {
          service: options.service.name,
          revision,
          functions: operations.map((o) => ({ name: nameOf(o), description: o.description, input: fieldsOf(o.inputSchema), method: o.method, path: o.path, source: options.sources?.[o.service] ?? "src/api.ts" })),
          readModels: await Promise.all(
            readModels.map(async (m) => ({
              name: m.name,
              version: await versionOf(ports.store, m),
              rows: await ports.store.collection(m.collection).count(),
              versions: m.versions.map((v) => ({ version: v.version, snapshot: hasSnapshot(v) })),
            })),
          ),
          events: { publishes: options.service.events?.publishes ?? [], subscribes: options.service.events?.subscribes ?? [], counts: { ...(await countEvents()) } },
          roles: Object.entries(options.roles ?? {}).map(([name, grants]) => ({ name, grants })),
          ...(options.frontend ? { frontend: { revision, ...options.frontend } } : {}),
          operations: [...metrics].map(([name, m]) => ({ name, calls: m.calls, errorShare: m.failed / m.calls, p95ms: p95(m.durations) })),
        };
      case "events": {
        const { after, limit, type, stream } = inputs.events.parse(raw);
        const slash = stream?.indexOf("/") ?? -1;
        const ref = stream && slash > 0 ? { type: stream.slice(0, slash), id: stream.slice(slash + 1) } : undefined;
        const events = await ports.log.readBack({ ...(after === undefined ? {} : { before: after }), limit: limit + 1, ...(type ? { type } : {}), ...(ref ? { stream: ref } : {}) });
        const page = events.slice(0, limit);
        return {
          events: page.map((e) => ({
            position: e.position,
            stream: `${e.stream.type}/${e.stream.id}`,
            type: e.type,
            ...(e.actor ? { actor: { id: e.actor.id, origin: e.actor.origin } } : {}),
            at: e.at,
            payload: e.payload,
          })),
          ...(events.length > limit ? { next: page.at(-1)!.position } : {}),
        };
      }
      case "rows": {
        const { readModel: name, after, limit } = inputs.rows.parse(raw);
        const page = await ports.store.collection(readModel(name).collection).scan({ limit, ...(after ? { after } : {}) });
        return { rows: page.items.map((i) => i.value), ...(page.next ? { next: page.next } : {}) };
      }
      case "invoke": {
        const { function: name, input } = inputs.invoke.parse(raw);
        const operation = operations.find((o) => nameOf(o) === name);
        if (!operation) throw new NotFoundError(`function ${name} not found`);
        const f = api[operation.service]![operation.name]!;
        const started = performance.now();
        const ms = () => Math.round(performance.now() - started);
        try {
          const output = await f.handle(f.input.parse(input), { actor: caller, platform: true });
          observe({ operation, ms: performance.now() - started, failed: false });
          log("info", `${name} by ${caller.id} (${caller.origin}) from the platform`, name);
          return { status: "ok", output: output ?? null, ms: ms() };
        } catch (error) {
          const refused = error instanceof RuleError || error instanceof ForbiddenError || error instanceof NotFoundError || error instanceof z.ZodError;
          observe({ operation, ms: performance.now() - started, failed: !refused });
          const message = error instanceof z.ZodError ? error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") : error instanceof Error ? error.message : String(error);
          log(refused ? "warn" : "error", `${name} by ${caller.id}: ${message}`, name);
          return { status: refused ? "refused" : "error", output: { message, ...(error instanceof RuleError ? { rule: error.rule } : {}) }, ms: ms() };
        }
      }
      case "migrate": {
        const { readModel: name, to } = inputs.migrate.parse(raw);
        const started = performance.now();
        const plan = await migrateReadModel(ports, readModel(name), to);
        const ms = Math.round(performance.now() - started);
        log("info", `${name} moved from version ${plan.from} to ${plan.to} by ${plan.mode} in ${ms} ms, by ${caller.id}`, "migrate");
        return { readModel: name, from: plan.from, to: plan.to, mode: plan.mode, ms };
      }
      case "logs": {
        const { level, limit } = inputs.logs.parse(raw);
        return { logs: logs.filter((l) => !level || l.level === level).reverse().slice(0, limit) };
      }
    }
  }

  return {
    observe,
    log,
    async handle(request) {
      if (!check) return fail(404, "the runtime API is off: FORECODE_DEPLOYMENT and FORECODE_PLATFORM are not set");
      const op = /\/_forecode\/runtime\/([a-z]+)\/?$/.exec(new URL(request.url).pathname)?.[1];
      if (!op || !(op in inputs)) return fail(404, `no operation ${op ?? ""}`);
      if (request.method !== "POST") return fail(405, "POST only");
      const token = request.headers.get("authorization")?.match(/^Bearer (.+)$/)?.[1];
      const claims = token ? await check.verify(token, op) : undefined;
      if (!claims) return fail(401, "a token of the platform for this deployment and operation");
      try {
        const text = await request.text();
        return json(200, await answer(op as RuntimeOperation, text ? JSON.parse(text) : {}, { id: claims.sub, origin: claims.origin }));
      } catch (error) {
        if (error instanceof NotFoundError) return fail(404, error.message);
        if (error instanceof MigrationError || error instanceof z.ZodError || error instanceof SyntaxError) return fail(422, error.message);
        log("error", `${op}: ${error instanceof Error ? error.message : String(error)}`, op);
        return fail(500, "the runtime failed; see its logs");
      }
    },
  };
}
