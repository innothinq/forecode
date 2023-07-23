/**
 * Settings model to configure the mail sender.
 * @property {string} type - the type of the mail sender, currently only "smtp" is supported. For additional types, please contact support.
 * @property {string} password - the password to authenticate with the mail server
 * @property {object} oauth - the oauth settings to authenticate with the mail server
 * @property {string} oauth.refreshToken - the initial oauth refresh token
 * @example
 * // Example for a gmail account
 * configureMailSender({
 *   type: "smtp",
 *   host: "smtp.gmail.com",
 *   port: 465,
 *   user: "",
 *   password: ""
 * });
 * @example
 * // Example for a gmail account with oauth
 * configureMailSender({
 *   type: "smtp",
 *   host: "smtp.gmail.com",
 *   port: 465,
 *   user: "",
 *   oauth: {
 *     clientId: "",
 *     clientSecret: "",
 *     refreshToken: ""
 *   }
 * });
 */
type MailSenderSettings = {
  type: "smtp",
  host: string,
  port: number,
  user: string,
  password?: string,
  oauth?: {
    clientId: string,
    clientSecret: string,
    refreshToken: string,
  },
  secure?: boolean = true,
};

/**
 * Configure the mail sender.
 * @param {MailSenderSettings} settings
 */
export function configureMailSender(settings: MailSenderSettings): void;

/**
 * Settings model to configure the authentication service.
 * @property {string} type - the type of the authentication service. For additional types or configurations, please contact support.
 */
type AuthenticationSettings = {
  type: "oauth",
  oauth: {
    clientId: string,
    clientSecret: string,
    redirectUri: string,
    scopes: Array<string>,
  },
} | {
  type: "saml",
  saml: {
    entryPoint: string,
    issuer: string,
    callbackUrl: string,
    cert: string,
  }, 
} | {
  type: "oidc",
  oidc: {
    issuer: string,
    clientId: string,
    clientSecret: string,
    redirectUri: string,
    scopes: Array<string>,
  },
} | {
  type: "inapp",
  inapp: {
    user: {
      collection: string,
      usernameField: string,
      passwordField: string,
      passwordHashMethod: 'sha256' | 'sha512',
      passwordSaltSecretId: string,
      emailField: string,
      roleField: string,
      enabledField: string,
    },
    rolePermission: {
      collection: string,
      permissionNameField: string,
      roleNameField: string,
    }
  },
} | {
  type: "social",
  social: {
    providers: Array<{
      name: string,
      clientId: string,
      clientSecret: string,
      redirectUri: string,
      scopes: Array<string>,
    }>,
  },
} | {
  type: "ldap",
  ldap: {
    url: string,
    bindDn: string,
    bindCredentials: string,
    searchBase: string,
    searchFilter: string,
    searchAttributes: Array<string>,
    tlsOptions: {
      ca: string,
    },
  },
};

/**
 * Configure the authentication service.
 * @param {AuthenticationSettings} settings
 */
export function configureAuthentication(settings: AuthenticationSettings): void;
