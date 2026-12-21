import { expect, it } from "vitest";
import { addressing, mailFromUrl, SMTP_TIMEOUT_MS } from "./mail.ts";

it("picks the transport by the URL and refuses an unknown one", () => {
  expect(mailFromUrl("smtps://no-reply%40example.com:secret@mail.example.com:465", "Accounts <no-reply@example.com>")).toHaveProperty("send", expect.any(Function));
  expect(() => mailFromUrl("carrier-pigeon://roof")).toThrow(/no transport for "carrier-pigeon:"/);
});

it("sends from the message's sender, else the default, and refuses mail without one", () => {
  expect(addressing("Kimlik <no-reply@example.org>", undefined)).toEqual({ from: "Kimlik <no-reply@example.org>" });
  expect(addressing(undefined, "Accounts <no-reply@example.com>")).toEqual({ from: "Accounts <no-reply@example.com>" });
  expect(() => addressing(undefined, undefined)).toThrow(/without sender/);
});

it("with a mailbox's own sender (MAIL_SENDER), sends from it under the message's name and answers go to the message's sender", () => {
  const sender = "hosted-kimlik@hosted.forecode.dev";
  expect(addressing("Kimlik <no-reply@example.org>", undefined, sender)).toEqual({ from: `"Kimlik" <${sender}>`, replyTo: "Kimlik <no-reply@example.org>" });
  expect(addressing("no-reply@example.org", undefined, sender)).toEqual({ from: sender, replyTo: "no-reply@example.org" });
  // a sender already on the mailbox's address needs no reply address
  expect(addressing(`Kimlik <${sender}>`, undefined, sender)).toEqual({ from: `"Kimlik" <${sender}>` });
  expect(addressing(undefined, undefined, sender)).toEqual({ from: sender });
});

it("gives up on a mail server that does not answer within seconds, not minutes", async () => {
  expect(SMTP_TIMEOUT_MS).toBeLessThanOrEqual(15_000);
});
