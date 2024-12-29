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
 * Push an event to a FIFO event bus.
 * @param event the event name
 * @param payload the event payload
 */
export function pushFifoEvent<T>(event: string, payload: T): Promise<void>;

/**
 * Push events to a FIFO event bus.
 * @param event the event name
 * @param payloads the event payloads
 */
export function pushFifoEvents<T>(event: string, payloads: Array<T>): Promise<void>;

/**
 * Pull events from the event bus.
 * @param event the event name
 * @param size the maximum number of events to pull
 * @param deleteAfterPulled whether to delete the events after pulled
 * @returns the unpulled event payloads
 */
export function pullEvents<T>(event: string, size?: number, deleteAfterPulled?: boolean = true): Promise<Array<T>>;

/**
 * Pull next event from the event bus.
 * @param event the event name
 * @param deleteAfterPulled whether to delete the event after pulled
 */
export function pullEvent<T>(event: string, deleteAfterPulled?: boolean = true): Promise<T>;

/**
 * Delete an event from the event bus.
 * @param event the event name
 * @param item the event payload
 */
export function deleteEvent<T>(event: string, item: T): Promise<void>;

/**
 * Pop last event from the event bus.
 * @param event the event name
 */
export function popEvent<T>(event: string): Promise<T>;

/**
 * Execute a function on an event.
 * @param event the event name
 * @param fn the function to run
 */
export function onEvent<T>(event: string, fn: (payload: T) => void): void;
