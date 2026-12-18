import { expect, it } from "vitest";
import { mailFromUrl } from "./mail.ts";

it("picks the transport by the URL and refuses an unknown one", () => {
  expect(mailFromUrl("smtps://no-reply%40example.com:secret@mail.example.com:465", "Accounts <no-reply@example.com>")).toHaveProperty("send", expect.any(Function));
  expect(() => mailFromUrl("carrier-pigeon://roof")).toThrow(/no transport for "carrier-pigeon:"/);
});
