import nodemailer from "nodemailer";
import type { Mail } from "@forecode/core";

/** How long the transport waits for the mail server: a sign-in form must not hang for minutes. */
export const SMTP_TIMEOUT_MS = 10_000;

/**
 * Who a mail is from. With a mailbox's own sender (`MAIL_SENDER`, e.g. a platform mailbox the service
 * may only send as), the mail goes from that address under the name the service gives, and answers go
 * to the service's own sender.
 */
export function addressing(from: string | undefined, defaultFrom: string | undefined, sender?: string): { from: string; replyTo?: string } {
  const wanted = from ?? defaultFrom;
  if (!sender) {
    if (!wanted) throw new Error("mail without sender: pass `from` or a default sender");
    return { from: wanted };
  }
  if (!wanted) return { from: sender };
  const named = /^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/.exec(wanted);
  const name = named?.[1]?.trim();
  const address = (named?.[2] ?? wanted).trim();
  const own = name ? `"${name.replace(/"/g, "")}" <${sender}>` : sender;
  return address.toLowerCase() === sender.toLowerCase() ? { from: own } : { from: own, replyTo: wanted };
}

/**
 * Mail by configuration: one URL (the secret `mail-url`) says how mail goes out; a service only sends.
 *
 * | URL | Transport |
 * | --- | --- |
 * | `smtps://user%40domain:password@mail.example.org:465`, `smtp://…:587` | SMTP (the platform's Stalwart, any mailbox) |
 *
 * `?tls.servername=mail.example.org` checks the server's certificate for that name when the URL names
 * the server otherwise (its address in the cluster). `sender` is `MAIL_SENDER` (see `addressing`).
 * Further transports (an HTTP API such as SES) are a new scheme here, not a change in any service.
 */
export function mailFromUrl(url: string, defaultFrom?: string, sender?: string): Mail {
  const scheme = new URL(url).protocol.replace(/:$/, "");
  switch (scheme) {
    case "smtp":
    case "smtps": {
      const transport = nodemailer.createTransport({ url, connectionTimeout: SMTP_TIMEOUT_MS, greetingTimeout: SMTP_TIMEOUT_MS, socketTimeout: 3 * SMTP_TIMEOUT_MS });
      return {
        async send(message) {
          const { from, replyTo } = addressing(message.from, defaultFrom, sender);
          await transport.sendMail({ from, ...(replyTo ? { replyTo } : {}), to: message.to, subject: message.subject, text: message.text, html: message.html });
        },
      };
    }
    default:
      throw new Error(`mail URL: no transport for "${scheme}:" (known: smtp, smtps)`);
  }
}
