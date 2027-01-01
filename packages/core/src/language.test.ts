import { expect, it } from "vitest";
import { languageOf, messageFor } from "./index.ts";

it("answers in the language the caller prefers, else in English", () => {
  expect(languageOf("de-DE,de;q=0.9,en;q=0.8")).toBe("de");
  expect(languageOf("en-US,en;q=0.9,de;q=0.8")).toBe("en");
  expect(languageOf("fr;q=0.9, de;q=0.5, en;q=0.7")).toBe("en");
  expect(languageOf("de;q=0, fr")).toBe("en");
  expect(languageOf(undefined)).toBe("en");
  expect(languageOf("fr", "de")).toBe("de");
  expect(messageFor("unauthenticated")).toBe("Please sign in.");
  expect(messageFor("unauthenticated", new Request("http://x", { headers: { "accept-language": "de" } }))).toBe("Bitte anmelden.");
});
