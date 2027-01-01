/**
 * A service describes how it runs, in its own repository (`forecode.service.ts`), by meaning only
 * (a database, mail, a bus), never by technology. The adapter of the target (`@forecode/kubernetes`,
 * later `@forecode/aws`) turns the description into what that target needs; the infrastructure
 * repository holds the platform, never a service's configuration.
 */
export interface ServiceDescriptor {
  /** DNS label: lower case letters, digits, `-`. Also the namespace and the database name. */
  name: string;
  /**
   * Where the service is reached: a host (`accounts.example.com`) or a host and a path (`example.org/accounts`).
   * Always over TLS; the target issues the certificates. Under a path the service sees `/`
   * (the prefix is removed), unless `keepPaths` (e.g. Next.js with `basePath`).
   */
  routes: string[];
  keepPaths?: boolean;
  /** Hosts that answer with a permanent redirect to another host, the path kept: `{ "www.example.org": "example.org" }`. */
  redirects?: Record<string, string>;
  port?: number;
  replicas?: number;
  /** Ports the service uses; each one becomes the platform connection it needs. */
  uses: { database?: boolean; bus?: boolean; storage?: boolean; mail?: boolean };
  /** Integration events, for documentation and the bus permissions. */
  events?: { publishes?: string[]; subscribes?: string[] };
  /** Jobs: a command of the same image on a schedule (cron syntax, the platform's time zone). */
  schedules?: { name: string; cron: string; command: string[] }[];
  /** Plain settings; secrets come from the platform by name, never as values. */
  env?: Record<string, string>;
  secrets?: string[];
  resources?: { cpu?: string; memory?: string };
  /**
   * The major version of each package the app is written for: `{ next: 16, react: 19 }`. Written as a plain object:
   * it is read before anything is installed. Minor and patch versions are the newest whenever the app is built;
   * `package.json` says `*`. `forecode upgrade` raises a major version.
   */
  stack?: Record<string, number>;
  /** The path the platform probes; it must answer 200 once the service can serve. */
  health?: string;
}

export function defineService(service: ServiceDescriptor): ServiceDescriptor {
  if (!/^[a-z]([a-z0-9-]{0,40}[a-z0-9])?$/.test(service.name)) {
    throw new Error(`service name "${service.name}": a DNS label of lower case letters, digits and -`);
  }
  if (service.routes.length === 0) throw new Error(`${service.name}: at least one route`);
  service.routes.forEach(parseRoute);
  for (const [from, to] of Object.entries(service.redirects ?? {})) {
    checkHost(from);
    checkHost(to);
  }
  for (const [name, major] of Object.entries(service.stack ?? {})) {
    if (!Number.isInteger(major) || major < 0) throw new Error(`stack "${name}": a major version, e.g. 16`);
  }
  return service;
}

export interface Route {
  host: string;
  /** `/` or a prefix without a trailing slash: `/accounts`. */
  path: string;
}

const HOST = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

function checkHost(host: string): string {
  if (!HOST.test(host)) throw new Error(`host "${host}": a lower case domain name, e.g. accounts.example.com`);
  return host;
}

/** `example.org/accounts` → `{ host: "example.org", path: "/accounts" }`. */
export function parseRoute(route: string): Route {
  const slash = route.indexOf("/");
  const host = checkHost(slash < 0 ? route : route.slice(0, slash));
  const path = slash < 0 ? "/" : route.slice(slash).replace(/\/+$/, "") || "/";
  if (!/^\/([a-z0-9._~-]+(\/[a-z0-9._~-]+)*)?$/i.test(path)) throw new Error(`route "${route}": the path has letters, digits, . _ ~ - and / only`);
  return { host, path };
}

/** The hosts a service needs a certificate for: its routes and its redirects. */
export function hostsOf(service: ServiceDescriptor): string[] {
  return [...new Set([...service.routes.map((r) => parseRoute(r).host), ...Object.keys(service.redirects ?? {})])];
}
