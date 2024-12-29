import { Aspect } from "./aspects";

/**
 * Function to create an aspect for authentication.
 * @param checker 
 */
export const auth = (checker: ((user: User) => boolean)) => {};

// TODO: think of type safetyness and extensibility
export type ROLE = string;

// TODO: think of type safetyness by register via `permit()`
export type PERMISSION = string;

/**
 * Model for representing a user.
 */
export interface User {
  id: string,
  name: string,
  email: string,
  roles: ROLE[],
  permissions: PERMISSION[],
}

/**
 * Function to check if a user has specific permissions.
 * @param permissions list of permissions to check
 * @example
 * // Check if the current user has the permission "READ_USERS"
 * hasPermission("READ_USERS");
 */
export function hasPermission(...permissions: Array<PERMISSION>): (user: User) => boolean;

/**
 * Function to check if a user has specific roles.
 * @param roles list of roles to check
 * @example
 * // Check if the current user has the role "ADMIN"
 * hasRole("ADMIN");
 */
export function hasRole(...roles: Array<ROLE>): (user: User) => boolean;

type Newable<T extends {new (...args: any[]): any}> = {new (...args: any[]): InstanceType<T>};

/**
 * Model for representing a data authorization target.
 * @property {Newable} collection - the interface type of the domain model type
 * @property {object} filter - the filter criteria to specify the target data
 * @property {Array<string>} fields - the fields of the specifed domain model
 */
type DataAuthorizationTarget<T extends Newable<T>> = {
  collection: T, filter?: Partial<InstanceType<T>>, fields?: Array<keyof InstanceType<T>>
};

const operationsMap = {
  "read": ["read"],
  "insert": ["insert"],
  "delete": ["delete"],
  "read-insert": ["read", "insert"],
  "read-insert-update": ["read", "insert", "update"],
  "full": ["read", "insert", "update", "delete"]
} as const;

/**
 * The operations users can be granted to perform on data.
 */
export type ProcessingOperation = keyof typeof operationsMap;
type NativeProcessingOperation = typeof operationsMap[ProcessingOperation][number];

type PermissionsWithFilterAndFields = Record<PERMISSION, Array<{filter?: Partial<any>, fields?: Array<keyof any>}>>;

/**
 * Function to register permissions for a specific operation on a specific target data model.
 * @param permission name of the permission which will be permitted to do operations and can be assigned to users
 * @param operation operations to permit
 * @param policies target of collection and filter/fields combinations to permit operations on
 * @example
 * // Permit users with the permission "READ_USERS" to read all users
 * permit("READ_USERS", "read", [{collection: User}]);
 * @example
 * // Permit users with the permission "READ_USERS" to read all users with the name "John"
 * permit("READ_JOHNS", "read", [{collection: User, filter: {name: "John"}}]);
 * @example
 * // Permit users with the permission "CHANGE_US_USERS_ADDRESS" to access and change all users from U.S. and only the fields "address", "city" and "state"
 * permit("CHANGE_US_USERS_ADDRESS", "read-insert-update", [{collection: User, filter: {country: "US"}, fields: ["address", "city", "state"]}]);
 */
export function permit<T extends Newable<T>>(permission: PERMISSION, operation: ProcessingOperation, policies: Array<DataAuthorizationTarget<T>>);

/**
 * Check if permissions are permitted to execute operation on target.
 * @param havingPermissions permissions the user have
 * @param targetCollection target collection / domain model type
 * @param operation 'read', 'insert', 'update' or 'delete'
 * @returns {boolean} for fully permitted or not, but an `Array<{filter?: object, fields?: Array<string>}>` for only permitted filters and fields combinations
 * @example
 * // Check if a user with the permission "READ_USERS" are allowed to read all users or which users are he permitted to read
 * isPermitted(["READ_USERS"], User, "read");
 * @example
 * // Check if a user with the permission "READ_JOHNS" are allowed to read all users or which users are he permitted to read
 * isPermitted(["READ_JOHNS"], User, "read");
 * // this call shall return
 * [{filter: {name: "John"}}]
 * @example
 * // Check if a user with the permission "CHANGE_US_USERS_ADDRESS" are allowed to access all users or which users are he permitted to access or change
 * isPermitted(["CHANGE_US_USERS_ADDRESS"], User, "read-insert-update");
 * // this call shall return
 * [{filter: {country: "US"}, fields: ["address", "city", "state"]}]
 */
export function isPermitted(havingPermissions: PERMISSION[], targetCollection: Newable<any>, operation: NativeProcessingOperation): boolean | {filter?: any, fields?: string[]}[];
