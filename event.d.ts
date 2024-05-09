/**
 * Send an email via configured mail settings.
 */
export function sendEmail(recipients: Array<string>, cc: Array<string>, bcc: Array<string>, subject: string, content: string): Promise<void>;

/**
 * Push an event to the event bus.
 * @param event the event name
 * @param payload the event payload
 */
export function pushEvent<T>(event: string, payload: T): Promise<void>;

/**
 * Push events to the event bus.
 * @param event the event name
 * @param payloads the event payloads
 */
export function pushEvents<T>(event: string, payloads: Array<T>): Promise<void>;

/**
 * Pull events from the event bus.
 * @param event the event name
 * @param size the maximum number of events to pull
 * @returns the unpulled event payloads
 */
export function pullEvents<T>(event: string, size?: number): Promise<Array<T>>;

/**
 * Pull next event from the event bus.
 * @param event the event name
 */
export function pullEvent<T>(event: string): Promise<T>;

/**
 * Pop last event from the event bus.
 * @param event the event name
 */
export function popEvent<T>(event: string): Promise<T>;
