
/**
 * Put a secret in the secret store
 * @param name
 * @param value
 */
export function putSecret(name: string, value: string): Promise<void>;

/**
 * Put a secret object in the secret store
 * @param name 
 * @param value 
 */
export function putSecretObject(name: string, value: Record<string, string>): Promise<void>;

/**
 * Put a secret file in the secret store
 * @param name 
 * @param {Buffer} buffer
 */
export function putSecretFile(name: string, buffer: Buffer): Promise<void>;

/**
 * Get a secret from the secret store
 * @param name 
 */
export function getSecret(name: string): Promise<string>;

/**
 * Get a secret object from the secret store
 * @param name 
 */
export function getSecretObject(name: string): Promise<Record<string, string>>;

/**
 * Get a secret file from the secret store
 * @param name 
 */
export function getSecretFile(name: string): Promise<Buffer>;
