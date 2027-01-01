import { ConcurrencyError, ForbiddenError, NotFoundError, RuleError, messageFor, type Actor } from "@forecode/core";

/**
 * Turns a use case into a Next.js route handler (App Router: `export const POST = route(…)`).
 * Uses only the web `Request`/`Response`, so it also runs in tests without Next.js.
 */
export interface RouteOptions<I, O> {
  /** Anything with `parse` (a Zod schema). GET reads the query string, other methods the JSON body. */
  input?: { parse(value: unknown): I };
  /** Who calls: from the session or a personal token. Undefined means anonymous. */
  actor?: (request: Request) => Promise<Actor | undefined>;
  /** Refuse anonymous callers (default true). */
  requireActor?: boolean;
  handle: (input: I, context: { actor?: Actor; request: Request; params: Record<string, string> }) => Promise<O>;
  status?: number;
}

type Handler = (request: Request, context?: { params?: Promise<Record<string, string>> | Record<string, string> }) => Promise<Response>;

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

export function route<I = undefined, O = unknown>(options: RouteOptions<I, O>): Handler {
  return async (request, context) => {
    try {
      const actor = await options.actor?.(request);
      if (!actor && options.requireActor !== false) return json(401, { error: "unauthenticated", message: messageFor("unauthenticated", request) });
      const params = (await context?.params) ?? {};
      let raw: unknown = undefined;
      if (request.method === "GET" || request.method === "HEAD") {
        raw = Object.fromEntries(new URL(request.url).searchParams);
      } else if (request.headers.get("content-length") !== "0") {
        const text = await request.text();
        raw = text ? JSON.parse(text) : undefined;
      }
      const input = options.input ? options.input.parse({ ...params, ...(raw as object) }) : (undefined as I);
      const output = await options.handle(input, { actor, request, params });
      return output === undefined ? new Response(null, { status: 204 }) : json(options.status ?? 200, output);
    } catch (error) {
      return toResponse(error, request);
    }
  };
}

/** An error as its HTTP status. forecode's own messages are in the language of the request, else in English. */
export function toResponse(error: unknown, request?: Request): Response {
  if (error instanceof SyntaxError) return json(400, { error: "invalid_json", message: messageFor("invalidJson", request) });
  if (error && typeof error === "object" && "issues" in error) return json(400, { error: "invalid_input", issues: (error as { issues: unknown }).issues });
  if (error instanceof NotFoundError) return json(404, { error: "not_found", message: error.message });
  if (error instanceof ForbiddenError) return json(403, { error: "forbidden", message: error.message });
  if (error instanceof ConcurrencyError) return json(409, { error: "conflict", message: messageFor("conflict", request) });
  if (error instanceof RuleError) return json(422, { error: error.rule, message: error.message });
  console.error(error);
  return json(500, { error: "internal", message: messageFor("internal", request) });
}
