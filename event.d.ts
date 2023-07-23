/**
 * Send an email via configured mail settings.
 */
export function sendEmail(recipients: Array<string>, cc: Array<string>, bcc: Array<string>, subject: string, content: string): Promise<void>;
