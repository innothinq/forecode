/**
 * The identity as the platform runs it: configuration only (`FORECODE_IDENTITY`, see configured.ts),
 * serving the runtime API, through which the platform registers apps and manages their people.
 */
import { defineService } from "@forecode/core";
import { createPorts, runtime } from "@forecode/runtime";
import { identityConfigFrom } from "./configured.ts";
import { serveIdentity } from "./server.ts";

const config = identityConfigFrom(process.env.FORECODE_IDENTITY);
const ports = await createPorts();
const service = defineService({ name: process.env.FORECODE_SERVICE ?? "identity", routes: [new URL(config.issuer).hostname], uses: { database: true, mail: true } });
await serveIdentity(ports, config, { runtime: (api) => runtime({ service, api, ports }) });
