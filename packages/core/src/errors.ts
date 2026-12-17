/** A write expected another version than the one stored: someone else wrote first. */
export class ConcurrencyError extends Error {
  readonly name = "ConcurrencyError";
  constructor(
    readonly target: string,
    readonly expected: number,
    readonly actual: number,
  ) {
    super(`${target}: expected version ${expected}, found ${actual}`);
  }
}

/** The thing asked for does not exist. */
export class NotFoundError extends Error {
  readonly name = "NotFoundError";
}

/** The caller may not do this. */
export class ForbiddenError extends Error {
  readonly name = "ForbiddenError";
}

/** A rule of the domain refuses the command; the message is meant for the person. */
export class RuleError extends Error {
  readonly name = "RuleError";
  constructor(
    readonly rule: string,
    message: string,
  ) {
    super(message);
  }
}
