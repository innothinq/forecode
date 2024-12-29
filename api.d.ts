type HttpMethod = 'GET' | 'POST' | 'PUT' | 'DELETE' | 'PATCH' | 'OPTIONS' | 'HEAD';

/**
 * Function to define a REST endpoint
 * @param method the HTTP method
 * @param host the host of the endpoint
 * @param path the path of the endpoint
 * @param fn the function to run
 */
export function rest(method: HttpMethod, host: string, path: string, fn: (request: HttpRequest) => Promise<HttpResponse>);
// TODO: add optional JSON schema or validation function

/**
 * Function to define a WebSocket endpoint
 * @param host the host of the endpoint
 * @param path the path of the endpoint
 * @param fn the function to run
 */
export function websocket(host: string, path: string, fn: (ws: WebSocket) => WebSocketResponse);

/**
 * Function to define a GraphQL endpoint
 * @param type the type of the operation
 * @param host the host of the endpoint
 * @param field the field of the operation
 * @param fn the function to run
 */
export function graphql(type: 'query' | 'mutation' | 'subscription', host: string, field: string, fn: Function);

// TODO: add support for gRPC
