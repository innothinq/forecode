import type { Tigris } from "@tigrisdata/core";

/**
 * Type of database migration scripts.
 * @property {function} up - function to run when migrating up while a version update
 * @property {function} down - function to run when migrating down while reverting a version update
 */
export type Migration = { up: (client: Tigris) => void, down: (client: Tigris) => void };

/**
 * The overall database client.
 */
export const client: Tigris;
