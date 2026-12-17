import nodemailer from "nodemailer";
import type { Mail } from "@forecode/core";

/**
 * Mail by configuration: one URL (the secret `mail-url`) says how mail goes out; a service only sends.
 *
 * | URL | Transport |
 * | --- | --- |
 * | `smtps://user%40domain:password@mail.example.org:465`, `smtp://…:587` | SMTP (the platform's Stalwart, any mailbox) |
 *
 * Further transports (an HTTP API such as SES) are a new scheme here, not a change in any service.
 */
export function mailFromUrl(url: string, defaultFrom?: string): Mail {
  const scheme = new URL(url).protocol.replace(/:$/, "");
  switch (scheme) {
    case "smtp":
    case "smtps": {
      const transport = nodemailer.createTransport(url);
      return {
        async send(message) {
          const from = message.from ?? defaultFrom;
          if (!from) throw new Error("mail without sender: pass `from` or a default sender");
          await transport.sendMail({ from, to: message.to, subject: message.subject, text: message.text, html: message.html });
        },
      };
    }
    default:
      throw new Error(`mail URL: no transport for "${scheme}:" (known: smtp, smtps)`);
  }
}
