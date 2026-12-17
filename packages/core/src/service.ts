/**
 * A service describes how it runs, in its own repository (`forecode.service.ts`), by meaning only
 * (a database, mail, a bus), never by technology. The adapter of the target (`@forecode/kubernetes`,
 * later `@forecode/aws`) turns the description into what that target needs; the infrastructure
 * repository holds the platform, never a service's configuration.
 */
export interface ServiceDescriptor {
  /** DNS label: lower case letters, digits, `-`. Also the namespace and the database name. */
  name: string;
  /** Hosts the service answers on, through the platform gateway. */
  hosts: string[];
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
  /** The path the platform probes; it must answer 200 once the service can serve. */
  health?: string;
}

export function defineService(service: ServiceDescriptor): ServiceDescriptor {
  if (!/^[a-z]([a-z0-9-]{0,40}[a-z0-9])?$/.test(service.name)) {
    throw new Error(`service name "${service.name}": a DNS label of lower case letters, digits and -`);
  }
  if (service.hosts.length === 0) throw new Error(`${service.name}: at least one host`);
  return service;
}
