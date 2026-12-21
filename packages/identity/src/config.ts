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
  apps?: Record<string, { roles: string[]; scopes?: string[] }>;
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
  texts?: Partial<Texts>;
  /** Refuse to start without the secrets (default: `NODE_ENV === "production"`). */
  production?: boolean;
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
  mailSubject: string;
  mailText: string;
  requestSubject: string;
  requestText: string;
}

/** German defaults; `{name}`, `{link}`, `{minutes}`, `{email}` are filled in. */
export const defaultTexts: Texts = {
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
  mailSubject: "{name}: Dein Anmeldelink",
  mailText: "Zum Anmelden bei {name} diesen Link öffnen (gilt {minutes} Minuten, nur einmal):\n\n{link}\n\nWenn du das nicht warst, kannst du diese E-Mail löschen.\n",
  requestSubject: "{name}: Anfrage von {email}",
  requestText: "{email} möchte sich bei {name} anmelden und ist noch nicht zugelassen.\n",
};

export function defineIdentity(config: IdentityConfig): IdentityConfig {
  const url = new URL(config.issuer);
  if (url.pathname !== "/" || url.search || url.hash) throw new Error(`issuer "${config.issuer}": a URL without a path`);
  const ids = new Set<string>();
  for (const client of config.clients) {
    if (ids.has(client.id)) throw new Error(`client "${client.id}" twice`);
    ids.add(client.id);
    if (client.redirectUris.length === 0) throw new Error(`client "${client.id}": at least one redirect URI`);
  }
  if (config.admission.admins.length === 0) throw new Error("at least one admin");
  return { ...config, issuer: url.origin };
}

export function fill(text: string, values: Record<string, string | number>): string {
  return text.replace(/\{(\w+)\}/g, (all, key: string) => (key in values ? String(values[key]) : all));
}
