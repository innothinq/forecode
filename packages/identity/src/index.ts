export * from "./config.ts";
export { allowed, identityPeople, normalizeEmail, people, type People, type Person, type Status } from "./people.ts";
export { createIdentity, serveIdentity, type Identity } from "./server.ts";
export { identityApi } from "./api.ts";
export { identityTokens, type TokenInfo, type Tokens } from "./tokens.ts";
