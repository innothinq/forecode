import { Duration } from "./duration";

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
export function putSecretObject(name: string, value: object): Promise<void>;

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
export function getSecretObject(name: string): Promise<object>;

/**
 * Get a secret file from the secret store
 * @param name 
 */
export function getSecretFile(name: string): Promise<Buffer>;

/**
 * Create a rotating secret
 * @param name
 * @param rotationPeriod - the period of rotation
 * @param valueFactory - the function to generate the secret value
 */
export function createRotatingSecret<T extends Buffer|string|object>(name: string, rotationPeriod: Duration, valueFactory: (previousSecretValue: T) => Promise<T>): Promise<void>;
