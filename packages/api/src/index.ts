import { z } from "zod";
import { ForbiddenError, NotFoundError, RuleError, messageFor, type Actor } from "@forecode/core";
import { toResponse } from "@forecode/next";

/**
 * A service's API is a set of functions. forecode maps each one, by its name, to an HTTP route, an MCP
 * tool and a typed client function, so the three never drift (API-first, AI-first, MCP-first):
 *
 * | Name | HTTP | MCP |
 * | --- | --- | --- |
 * | `readings.create` | `POST /api/readings` (201) | `readings_create` |
 * | `readings.get` | `GET /api/readings/{id}` | `readings_get` (read-only) |
 * | `readings.list`, `readings.mine` | `GET /api/readings`, `GET /api/readings/mine` | read-only |
 * | `readings.delete` | `DELETE /api/readings/{id}` | destructive |
 * | `readings.addPassage` | `POST /api/readings/{id}/add-passage` | `readings_add_passage` |
 * | `readings.removePassage` | `DELETE /api/readings/{id}/remove-passage` | destructive |
 *
 * Verbs: `get list find search mine history count` read (GET, query string), `delete remove` delete
 * (DELETE, query string), everything else changes (POST, JSON body). An `id` in the input goes into the
 * path. `http` overrides the mapping where the rule does not fit.
 */

export interface Context {
  actor?: Actor;
  request?: Request;
  /**
   * Called by the platform through the runtime API (`invoke`), which checked who may: a function that
   * only admins may run can let the platform's caller run it (an identity's apps and access, which
   * forecode.dev lets an app's leads manage).
   */
  platform?: boolean;
}

export interface Fn<S extends z.ZodType = z.ZodType, O = unknown> {
  readonly description: string;
  readonly input: S;
  readonly handle: (input: z.output<S>, context: Context) => Promise<O>;
  /** No caller needed (a public page, the sign-in). */
  readonly public?: boolean;
  readonly http?: { method?: Method; path?: string };
}

export type Method = "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- any input schema and output
export type Api = Record<string, Record<string, Fn<any, any>>>;

export function fn<S extends z.ZodType, O>(def: Fn<S, O>): Fn<S, O> {
  return def;
}

export function defineApi<A extends Api>(api: A): A {
  for (const [service, fns] of Object.entries(api)) {
    if (!/^[a-z][a-zA-Z0-9]*$/.test(service)) throw new Error(`service "${service}": camelCase letters and digits`);
    for (const name of Object.keys(fns)) {
      if (!/^[a-z][a-zA-Z0-9]*$/.test(name)) throw new Error(`function "${service}.${name}": camelCase letters and digits`);
    }
  }
  return api;
}

/* ---------- mapping ---------- */

export interface Operation {
  service: string;
  name: string;
  method: Method;
  /** With `{id}` for a path parameter. */
  path: string;
  tool: string;
  description: string;
  readOnly: boolean;
  destructive: boolean;
  public: boolean;
  status: number;
  inputSchema: Record<string, unknown>;
}

const kebab = (s: string) => s.replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase();
const snake = (s: string) => s.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase();
const READ = /^(get|list|find|search|mine|history|count)([A-Z]|$)/;
const REMOVE = /^(delete|remove)([A-Z]|$)/;

export function mapping(service: string, name: string, f: Fn): Operation {
  // By shape, not instanceof: a service may bring its own copy of zod.
  const shape = (f.input as { shape?: object }).shape;
  const keys = shape && typeof shape === "object" ? Object.keys(shape) : [];
  const base = `/api/${kebab(service)}`;
  const withId = keys.includes("id") ? `${base}/{id}` : base;
  const read = READ.test(name);
  const remove = REMOVE.test(name);
  let method: Method = read ? "GET" : remove ? "DELETE" : "POST";
  let path: string;
  if (name === "get" || name === "delete" || name === "remove") path = withId;
  else if (name === "list" || name === "create") path = base;
  else path = `${withId}/${kebab(name)}`;
  method = f.http?.method ?? method;
  path = f.http?.path ?? path;
  const schema = z.toJSONSchema(f.input, { target: "draft-7", io: "input", unrepresentable: "any" }) as Record<string, unknown>;
  delete schema.$schema;
  return {
    service,
    name,
    method,
    path,
    tool: `${snake(service)}_${snake(name)}`,
    description: f.description,
    readOnly: method === "GET",
    destructive: method === "DELETE",
    public: f.public ?? false,
    status: name === "create" ? 201 : 200,
    inputSchema: schema,
  };
}

/** The contract of an API: what the SDK, the MCP tool list and the documentation are made from. */
export function contract(api: Api): Operation[] {
  return Object.entries(api).flatMap(([service, fns]) => Object.entries(fns).map(([name, f]) => mapping(service, name, f)));
}

/* ---------- server ---------- */

export interface ServeOptions {
  /** Who calls, from a session or a token; undefined means anonymous. */
  actor?: (request: Request) => Promise<Actor | undefined>;
  /** Told of every call of a function once it is answered: how long it took and whether it failed (the runtime's metrics). */
  observe?: (call: { operation: Operation; ms: number; failed: boolean }) => void;
}

/** Runs a call and tells `observe` about it; a refusal of the domain counts as an answer, not a failure. */
async function observed<T>(options: ServeOptions, operation: Operation, call: () => Promise<T>): Promise<T> {
  if (!options.observe) return call();
  const started = performance.now();
  let failed = true;
  try {
    const result = await call();
    failed = false;
    return result;
  } catch (error) {
    failed = !(error instanceof RuleError || error instanceof ForbiddenError || error instanceof NotFoundError || error instanceof z.ZodError);
    throw error;
  } finally {
    options.observe({ operation, ms: performance.now() - started, failed });
  }
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

function compile(path: string) {
  const names: string[] = [];
  const source = path.replace(/[.*+?^$()|[\]\\]/g, "\\$&").replace(/\\?\{(\w+)\\?\}/g, (_, n: string) => (names.push(n), "([^/]+)"));
  return { regex: new RegExp(`^${source}/?$`), names };
}

type Property = { type?: string | string[]; items?: Property; anyOf?: Property[] };

/**
 * A query string as the input's types say: `limit=5` a number, `exact=false` a boolean, `works=a,b`,
 * `works=a&works=b` or `works=["a","b"]` (as the client sends it) an array. Anything else stays text.
 */
function fromQuery(params: URLSearchParams, schema: Record<string, unknown>): Record<string, unknown> {
  const properties = (schema.properties ?? {}) as Record<string, Property>;
  /** A nullable field is given as alternatives: the one that is not null counts. */
  const known = (p: Property | undefined): Property | undefined => p?.anyOf?.find((one) => one.type !== "null") ?? p;
  const typeOf = (p: Property | undefined) => [p?.type ?? []].flat().find((t) => t !== "null");
  const value = (text: string, p: Property | undefined): unknown => {
    const type = typeOf(p);
    if ((type === "number" || type === "integer") && text.trim() !== "" && !Number.isNaN(Number(text))) return Number(text);
    if (type === "boolean" && (text === "true" || text === "false")) return text === "true";
    return text;
  };
  const list = (texts: string[], p: Property | undefined): unknown => {
    if (texts.length === 1 && texts[0]!.startsWith("[")) {
      try {
        return JSON.parse(texts[0]!);
      } catch {
        // not JSON: a value that starts with "["
      }
    }
    return texts.flatMap((v) => v.split(",")).filter(Boolean).map((v) => value(v, p?.items));
  };
  const raw: Record<string, unknown> = {};
  for (const key of new Set(params.keys())) {
    const p = known(properties[key]);
    const all = params.getAll(key);
    raw[key] = typeOf(p) === "array" ? list(all, p) : value(all.at(-1)!, p);
  }
  return raw;
}

/** One handler for every function of the API: `app/api/[...path]/route.ts` exports it per method. */
export function handler(api: Api, options: ServeOptions = {}): (request: Request) => Promise<Response> {
  // Literal paths win over parameters: `/api/readings/mine` before `/api/readings/{id}`.
  const routes = contract(api)
    .map((op) => ({ op, f: api[op.service]![op.name]!, ...compile(op.path) }))
    .sort((a, b) => a.names.length - b.names.length);
  return async (request) => {
    const url = new URL(request.url);
    const candidates = routes.filter((r) => r.regex.test(url.pathname));
    const route = candidates.find((r) => r.op.method === request.method);
    if (!route) return candidates.length ? json(405, { error: "method_not_allowed" }) : json(404, { error: "not_found", message: messageFor("noFunction", request) });
    try {
      const match = route.regex.exec(url.pathname)!;
      const params = Object.fromEntries(route.names.map((n, i) => [n, decodeURIComponent(match[i + 1]!)]));
      let raw: Record<string, unknown> = {};
      if (route.op.method === "GET" || route.op.method === "DELETE") raw = fromQuery(url.searchParams, route.op.inputSchema);
      else {
        const text = await request.text();
        raw = text ? JSON.parse(text) : {};
      }
      return await invoke(route.f, route.op, { ...raw, ...params }, request, options);
    } catch (error) {
      return toResponse(error, request);
    }
  };
}

/** A service calls only the functions it was granted; people and AIs are the domain's to check. */
function granted(actor: Actor | undefined, op: Operation): void {
  if (actor?.origin !== "service" || op.public) return;
  if (!actor.functions?.includes(`${op.service}.${op.name}`)) throw new ForbiddenError(`${op.service}.${op.name} is not granted to this service`);
}

async function invoke(f: Fn, op: Operation, raw: unknown, request: Request, options: ServeOptions): Promise<Response> {
  const actor = await options.actor?.(request);
  if (!actor && !op.public) return json(401, { error: "unauthenticated", message: messageFor("unauthenticated", request) });
  granted(actor, op);
  const output = await observed(options, op, () => f.handle(f.input.parse(raw), { actor, request }));
  return output === undefined ? new Response(null, { status: 204 }) : json(op.status, output);
}

/** Next.js App Router: `export const { GET, POST, PATCH, PUT, DELETE } = routes(handler(api, …))`. */
export function routes(handle: (request: Request) => Promise<Response>) {
  return { GET: handle, POST: handle, PATCH: handle, PUT: handle, DELETE: handle };
}

/* ---------- MCP ---------- */

const PROTOCOL = "2025-06-18";

/**
 * The API as an MCP server (JSON-RPC over streamable HTTP, answers as JSON): `initialize`,
 * `tools/list`, `tools/call`. A refusal of the domain is a tool error the AI can read and act on.
 * `instructions`: how to work with the server; clients give them to the AI before its first call.
 */
export function mcp(api: Api, options: ServeOptions & { name: string; version?: string; instructions?: string }): (request: Request) => Promise<Response> {
  const ops = contract(api);
  const byTool = new Map(ops.map((op) => [op.tool, op]));
  return async (request) => {
    if (request.method !== "POST") return json(405, { error: "method_not_allowed" });
    let message: { id?: string | number; method?: string; params?: Record<string, unknown> };
    try {
      message = JSON.parse(await request.text());
    } catch {
      return json(400, { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
    }
    const reply = (result: unknown) => json(200, { jsonrpc: "2.0", id: message.id ?? null, result });
    const fail = (code: number, text: string) => json(200, { jsonrpc: "2.0", id: message.id ?? null, error: { code, message: text } });
    if (message.id === undefined) return new Response(null, { status: 202 }); // a notification
    switch (message.method) {
      case "initialize":
        return reply({ protocolVersion: PROTOCOL, capabilities: { tools: {} }, serverInfo: { name: options.name, version: options.version ?? "0.0.0" }, ...(options.instructions ? { instructions: options.instructions } : {}) });
      case "ping":
        return reply({});
      case "tools/list":
        return reply({
          tools: ops.map((op) => ({
            name: op.tool,
            description: op.description,
            inputSchema: op.inputSchema,
            annotations: { readOnlyHint: op.readOnly, destructiveHint: op.destructive },
          })),
        });
      case "tools/call": {
        const op = byTool.get(String(message.params?.name));
        if (!op) return fail(-32602, `Unknown tool: ${String(message.params?.name)}`);
        const actor = await options.actor?.(request);
        if (!actor && !op.public) return json(401, { jsonrpc: "2.0", id: message.id, error: { code: -32001, message: messageFor("unauthenticated", request) } });
        try {
          granted(actor, op);
          const f = api[op.service]![op.name]!;
          const output = await observed(options, op, () => f.handle(f.input.parse(message.params?.arguments ?? {}), { actor, request }));
          const content = [{ type: "text", text: output === undefined ? "OK" : JSON.stringify(output) }];
          return reply(output !== null && typeof output === "object" && !Array.isArray(output) ? { content, structuredContent: output } : { content });
        } catch (error) {
          const response = toResponse(error, request);
          const body = (await response.json()) as { message?: string; issues?: unknown };
          return reply({ content: [{ type: "text", text: body.message ?? JSON.stringify(body.issues ?? body) }], isError: true });
        }
      }
      default:
        return fail(-32601, `Method not found: ${String(message.method)}`);
    }
  };
}

/* ---------- client ---------- */

export type Client<A extends Api> = {
  [S in keyof A]: { [F in keyof A[S]]: A[S][F] extends Fn<infer Z, infer O> ? (input: z.input<Z>) => Promise<O> : never };
};

export class ApiError extends Error {
  readonly name = "ApiError";
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export interface ClientOptions {
  baseUrl: string;
  /** A personal token or the session's access token. */
  token?: string | (() => Promise<string | undefined>);
  fetch?: (request: Request) => Promise<Response>;
}

/**
 * A typed client from a contract: `createClient<typeof api>(contract, { baseUrl })`. Only the type of the
 * API is imported, never its code; the SDK of a platform bundles the contracts of its services.
 */
export function createClient<A extends Api>(operations: Operation[], options: ClientOptions): Client<A> {
  const send = options.fetch ?? ((request: Request) => fetch(request));
  const client: Record<string, Record<string, (input?: Record<string, unknown>) => Promise<unknown>>> = {};
  for (const op of operations) {
    (client[op.service] ??= {})[op.name] = async (input = {}) => {
      const rest = { ...input };
      const path = op.path.replace(/\{(\w+)\}/g, (_, n: string) => {
        const value = rest[n];
        delete rest[n];
        return encodeURIComponent(String(value));
      });
      const url = new URL(path, options.baseUrl);
      const headers: Record<string, string> = {};
      const token = typeof options.token === "function" ? await options.token() : options.token;
      if (token) headers.authorization = `Bearer ${token}`;
      let body: string | undefined;
      if (op.method === "GET" || op.method === "DELETE") {
        for (const [k, v] of Object.entries(rest)) if (v !== undefined) url.searchParams.set(k, typeof v === "string" ? v : JSON.stringify(v));
      } else {
        headers["content-type"] = "application/json";
        body = JSON.stringify(rest);
      }
      const response = await send(new Request(url, { method: op.method, headers, body }));
      if (response.status === 204) return undefined;
      const payload = (await response.json().catch(() => ({}))) as { error?: string; message?: string };
      if (response.ok) return payload;
      const text = payload.message ?? `${op.method} ${path}: ${response.status}`;
      if (response.status === 403) throw new ForbiddenError(text);
      if (response.status === 404) throw new NotFoundError(text);
      if (response.status === 422) throw new RuleError(payload.error ?? "rule", text);
      throw new ApiError(response.status, payload.error ?? "error", text);
    };
  }
  return client as Client<A>;
}
