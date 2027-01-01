import type { Language } from "@forecode/core";

/**
 * Everything a product configures; the rest is forecode. Secrets are named, never given: their values
 * come from the `Secrets` port (Kubernetes secrets in the cluster, `.forecode/secrets/` locally).
 */
export interface IdentityConfig {
  /** The public URL, without a path: `https://accounts.example.com`. */
  issuer: string;
  /** Shown on the pages and in the mails: `Accounts`. */
  name: string;
  /** Sender of the sign-in mails: `Accounts <no-reply@example.com>`. */
  mailFrom: string;
  /** The fixed apps that sign in (OIDC clients: authorization code with PKCE); more are registered at runtime. */
  clients: ClientConfig[];
  /**
   * Per app: its roles, sent as the claim `roles: { <app>: [...] }`, and the scopes a personal token
   * for it may carry (`translate`, `read` …).
   */
  apps?: Record<string, { roles: string[]; scopes?: string[]; mcp?: McpConfig }>;
  /** Personal tokens start with it: `<prefix>_…` (default `fc`). */
  tokenPrefix?: string;
  admission: {
    /** Admitted on their first sign-in: addresses, domains (`@example.com`) or `*`. Others become requests. */
    allow?: string[];
    /** They admit requests and get a mail for each one. */
    admins: string[];
  };
  /** Names of the secrets; the defaults are shown. */
  secrets?: {
    /** JWKS with private keys, `{"keys":[…]}`; the first signs. Default `signing-keys`. */
    signingKeys?: string;
    /** Keys for the cookies, separated by commas; the first signs. Default `cookie-keys`. */
    cookieKeys?: string;
  };
  linkMinutes?: number;
  sessionDays?: number;
  /** For a browser that asks for neither German nor English, and the mails to the admins (default `en`). */
  language?: Language;
  /** Own words, in place of forecode's in every language. */
  texts?: Partial<Texts>;
  /** Refuse to start without the secrets (default: `NODE_ENV === "production"`). */
  production?: boolean;
}

/** An app's MCP address that AI agents connect to by OAuth: with the link alone, a sign-in and a consent. */
export interface McpConfig {
  /** As the app's `/.well-known/oauth-protected-resource` names it: `https://app.example.com/mcp`. */
  url: string;
  /** What each scope allows, in the words of the consent page; the scope's name otherwise. */
  scopes?: Record<string, string>;
  /** How long a person's consent lasts (default 90). */
  days?: number;
}

export interface ClientConfig {
  id: string;
  redirectUris: string[];
  postLogoutRedirectUris?: string[];
  /** The name of the secret with the client secret; without it the client is public (PKCE only). */
  secret?: string;
}

export interface Texts {
  signIn: string;
  email: string;
  sendLink: string;
  checkMail: string;
  confirm: string;
  confirmButton: string;
  linkInvalid: string;
  sameBrowser: string;
  invalidEmail: string;
  mailFailed: string;
  unexpected: string;
  mailSubject: string;
  mailText: string;
  agentTitle: string;
  agentText: string;
  agentReturn: string;
  agentNone: string;
  agentAllow: string;
  agentCancel: string;
  requestSubject: string;
  requestText: string;
}

/** `{name}`, `{link}`, `{minutes}`, `{email}`, `{agent}`, `{host}`, `{days}` are filled in. */
export const defaultTexts: Record<Language, Texts> = {
  en: {
    signIn: "Sign in to {name}",
    email: "Email address",
    sendLink: "Send sign-in link",
    checkMail: "If the address is admitted, an email with the sign-in link arrives in a moment. It is valid for {minutes} minutes.",
    confirm: "Confirm your sign-in to {name}",
    confirmButton: "Sign in now",
    linkInvalid: "This link is no longer valid. Please request a new one.",
    sameBrowser: "Please open the link in the browser you started signing in with, or sign in again.",
    invalidEmail: "This is not a valid email address.",
    mailFailed: "The email could not be sent just now. Please try again in a moment.",
    unexpected: "An unexpected error occurred.",
    mailSubject: "{name}: your sign-in link",
    mailText: "Open this link to sign in to {name} (valid for {minutes} minutes, once):\n\n{link}\n\nIf this was not you, you can delete this email.\n",
    agentTitle: "Connect {agent} to {name}?",
    agentText: "{agent} would act as you ({email}) for {days} days. You can end this at any time.",
    agentReturn: "You return to {host}. Continue only if you started this yourself and know this address.",
    agentNone: "Choose at least one.",
    agentAllow: "Allow",
    agentCancel: "Cancel",
    requestSubject: "{name}: request from {email}",
    requestText: "{email} would like to sign in to {name} and is not admitted yet.\n",
  },
  de: {
    signIn: "Anmelden bei {name}",
    email: "E-Mail-Adresse",
    sendLink: "Anmeldelink senden",
    checkMail: "Wenn die Adresse zugelassen ist, kommt gleich eine E-Mail mit dem Anmeldelink. Er gilt {minutes} Minuten.",
    confirm: "Anmeldung bei {name} bestätigen",
    confirmButton: "Jetzt anmelden",
    linkInvalid: "Dieser Link ist nicht mehr gültig. Bitte einen neuen anfordern.",
    sameBrowser: "Bitte den Link im selben Browser öffnen, in dem die Anmeldung begonnen hat, oder neu anmelden.",
    invalidEmail: "Das ist keine gültige E-Mail-Adresse.",
    mailFailed: "Die E-Mail konnte gerade nicht gesendet werden. Bitte gleich noch einmal versuchen.",
    unexpected: "Ein unerwarteter Fehler ist aufgetreten.",
    mailSubject: "{name}: Dein Anmeldelink",
    mailText: "Zum Anmelden bei {name} diesen Link öffnen (gilt {minutes} Minuten, nur einmal):\n\n{link}\n\nWenn du das nicht warst, kannst du diese E-Mail löschen.\n",
    agentTitle: "{agent} mit {name} verbinden?",
    agentText: "{agent} handelt dann {days} Tage lang als du ({email}). Du kannst das jederzeit beenden.",
    agentReturn: "Danach geht es zurück zu {host}. Fahre nur fort, wenn du das selbst begonnen hast und diese Adresse kennst.",
    agentNone: "Bitte mindestens eines wählen.",
    agentAllow: "Erlauben",
    agentCancel: "Abbrechen",
    requestSubject: "{name}: Anfrage von {email}",
    requestText: "{email} möchte sich bei {name} anmelden und ist noch nicht zugelassen.\n",
  },
};

export const textsOf = (config: IdentityConfig, language: Language = config.language ?? "en"): Texts => ({ ...defaultTexts[language], ...config.texts });

export function defineIdentity(config: IdentityConfig): IdentityConfig {
  const url = new URL(config.issuer);
  if (url.pathname !== "/" || url.search || url.hash) throw new Error(`issuer "${config.issuer}": a URL without a path`);
  const ids = new Set<string>();
  for (const client of config.clients) {
    if (ids.has(client.id)) throw new Error(`client "${client.id}" twice`);
    ids.add(client.id);
    if (client.redirectUris.length === 0) throw new Error(`client "${client.id}": at least one redirect URI`);
  }
  const addresses = Object.values(config.apps ?? {}).flatMap((app) => (app.mcp ? [app.mcp.url] : []));
  if (new Set(addresses).size < addresses.length) throw new Error("two apps with the same MCP address");
  for (const [id, app] of Object.entries(config.apps ?? {})) if (app.mcp && !app.scopes?.length) throw new Error(`app "${id}": an MCP address needs scopes`);
  if (config.admission.admins.length === 0) throw new Error("at least one admin");
  return { ...config, issuer: url.origin };
}

export function fill(text: string, values: Record<string, string | number>): string {
  return text.replace(/\{(\w+)\}/g, (all, key: string) => (key in values ? String(values[key]) : all));
}
