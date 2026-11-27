export class RunmeldError extends Error {
  constructor(message: string) {
    super(message);
    this.name = new.target.name;
  }
}

export class SpecError extends RunmeldError {
  readonly issues: readonly string[];

  constructor(issues: readonly string[]) {
    super(`invalid task spec:\n${issues.map((issue) => `  - ${issue}`).join('\n')}`);
    this.issues = issues;
  }
}

export class InvalidTransitionError extends RunmeldError {}

export class NotFoundError extends RunmeldError {}

export class LeaseBusyError extends RunmeldError {}

export class LeaseLostError extends RunmeldError {}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
