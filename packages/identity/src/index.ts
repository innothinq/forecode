export * from "./config";
export { allowed, identityPeople, normalizeEmail, people, type People, type Person, type Status } from "./people";
export { createIdentity, serveIdentity, type Identity } from "./server";
export { identityApi } from "./api";
export { identityTokens, type TokenInfo, type Tokens } from "./tokens";
