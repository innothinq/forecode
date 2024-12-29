
/**
 * Put an object into object storage
 * @param key path to the object
 * @param value the object to store
 */
export function putObject(key: string, value: Buffer | string, options?: PutObjectConfig): Promise<void>;

/**
 * Get an object from object storage
 * @param key path to the object
 */
export function getObject(key: string): Promise<Buffer>;

/**
 * Delete an object from object storage
 * @param key path to the object
 */
export function deleteObject(key: string): Promise<void>;

/**
 * List objects in object storage with a given prefix
 * @param prefix path prefix to list
 */
export function listObjects(prefix: string): Promise<Array<string>>;

/**
 * Create a pre-signed PUT link for an object
 * @param key path to the object
 * @param options options for the PUT link
 */
export function createPutLink(key: string, options?: PutObjectConfig): Promise<string>;

/**
 * Create a pre-signed GET link for an object
 * @param key path to the object
 */
export function createGetLink(key: string): Promise<string>;

type PutObjectConfig = {
  overwrite?: boolean = true,
};
