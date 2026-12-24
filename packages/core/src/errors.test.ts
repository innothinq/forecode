import { describe, expect, it, vi } from "vitest";
import * as first from "./errors.ts";

describe("errors in an app that holds this module twice", () => {
  it("are recognised by the other copy, each as its own kind only", async () => {
    vi.resetModules();
    const second = await import("./errors.ts");
    expect(second.RuleError).not.toBe(first.RuleError);
    const errors = [new second.RuleError("title", "No title."), new second.NotFoundError("x"), new second.ForbiddenError("x"), new second.ConcurrencyError("x", 1, 2)];
    const kinds = [first.RuleError, first.NotFoundError, first.ForbiddenError, first.ConcurrencyError];
    expect(errors.map((e) => kinds.map((kind) => e instanceof kind))).toEqual([0, 1, 2, 3].map((i) => kinds.map((_, k) => i === k)));
    expect(errors.every((e) => e instanceof Error)).toBe(true);
    for (const other of [new Error("x"), null, undefined, "RuleError", { name: "RuleError" }]) expect(other instanceof first.RuleError).toBe(false);
  });

  it("leave a class derived from them a kind of its own", () => {
    class Full extends first.RuleError {}
    expect(new Full("full", "Full.") instanceof first.RuleError).toBe(true);
    expect(new Full("full", "Full.") instanceof Full).toBe(true);
    expect(new first.RuleError("title", "No title.") instanceof Full).toBe(false);
  });
});
