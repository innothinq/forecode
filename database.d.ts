
// TODO: Adjust the necessary types for the database client and migrations
type DatabaseClient = {
  /**
   * Execute a SQL or CQL query.
   * @param {string} query - the SQL or CQL query to execute
   * @param {Array<any>} [params] - the parameters to pass to the query
   */
  execute: (query: string, params?: Array<any>) => void,
  /**
   * Query a SQL or CQL query.
   * @param {string} query - the SQL or CQL query to execute
   * @param {Array<any>} [params] - the parameters to pass to the query
   * @returns {Array<any>} the query results
   */
  query: (query: string, params?: Array<any>) => Array<any>,
}

/**
 * Type of database migration scripts.
 * @property {function} up - function to run when migrating up while a version update
 * @property {function} down - function to run when migrating down while reverting a version update
 */
export type Migration = { up: (client: DatabaseClient) => void, down: (client: DatabaseClient) => void };

/**
 * The overall database client.
 */
export const client: DatabaseClient;
