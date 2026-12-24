/**
 * A bundler may put this module into an app twice (once in the app's bundle, once for a package it leaves
 * outside). `instanceof` then compares two classes of the same name and misses, and a refusal would be
 * answered as a crash. Each error carries a mark of its kind that all copies share.
 */
const mark = (kind: string) => Symbol.for(`forecode.${kind}`);

function isKind(kind: string, base: unknown, asked: unknown, value: unknown): boolean {
  // a class an app derives from one of these is a kind of its own
  if (asked !== base) return Function.prototype[Symbol.hasInstance].call(asked, value);
  return typeof value === "object" && value !== null && Reflect.get(value, mark(kind)) === true;
}

class Marked extends Error {
  constructor(kind: string, message?: string, options?: ErrorOptions) {
    super(message, options);
    Object.defineProperty(this, mark(kind), { value: true });
  }
}

/** A write expected another version than the one stored: someone else wrote first. */
export class ConcurrencyError extends Marked {
  readonly name = "ConcurrencyError";
  constructor(
    readonly target: string,
    readonly expected: number,
    readonly actual: number,
  ) {
    super("ConcurrencyError", `${target}: expected version ${expected}, found ${actual}`);
  }
  static [Symbol.hasInstance](value: unknown): boolean {
    return isKind("ConcurrencyError", ConcurrencyError, this, value);
  }
}

/** The thing asked for does not exist. */
export class NotFoundError extends Marked {
  readonly name = "NotFoundError";
  constructor(message?: string, options?: ErrorOptions) {
    super("NotFoundError", message, options);
  }
  static [Symbol.hasInstance](value: unknown): boolean {
    return isKind("NotFoundError", NotFoundError, this, value);
  }
}

/** The caller may not do this. */
export class ForbiddenError extends Marked {
  readonly name = "ForbiddenError";
  constructor(message?: string, options?: ErrorOptions) {
    super("ForbiddenError", message, options);
  }
  static [Symbol.hasInstance](value: unknown): boolean {
    return isKind("ForbiddenError", ForbiddenError, this, value);
  }
}

/** A rule of the domain refuses the command; the message is meant for the person. */
export class RuleError extends Marked {
  readonly name = "RuleError";
  constructor(
    readonly rule: string,
    message: string,
  ) {
    super("RuleError", message);
  }
  static [Symbol.hasInstance](value: unknown): boolean {
    return isKind("RuleError", RuleError, this, value);
  }
}
