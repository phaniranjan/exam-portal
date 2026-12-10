export type AttemptLifecycleErrorCode =
  | 'INVALID_STATE_TRANSITION'
  | 'ATTEMPT_EXPIRED'
  | 'ATTEMPT_OWNERSHIP_MISMATCH'
  | 'SESSION_CONFLICT'
  | 'INVALID_ATTEMPT_INPUT';

export class AttemptLifecycleError extends Error {
  readonly code: AttemptLifecycleErrorCode;

  constructor(code: AttemptLifecycleErrorCode, message: string) {
    super(message);
    this.name = 'AttemptLifecycleError';
    this.code = code;
  }
}

export class InvalidAttemptTransitionError extends AttemptLifecycleError {
  constructor(message: string) {
    super('INVALID_STATE_TRANSITION', message);
    this.name = 'InvalidAttemptTransitionError';
  }
}

export class AttemptExpiredError extends AttemptLifecycleError {
  constructor(message: string) {
    super('ATTEMPT_EXPIRED', message);
    this.name = 'AttemptExpiredError';
  }
}

export class AttemptOwnershipError extends AttemptLifecycleError {
  constructor(message: string) {
    super('ATTEMPT_OWNERSHIP_MISMATCH', message);
    this.name = 'AttemptOwnershipError';
  }
}

export class SessionConflictError extends AttemptLifecycleError {
  constructor(message: string) {
    super('SESSION_CONFLICT', message);
    this.name = 'SessionConflictError';
  }
}

export class InvalidAttemptInputError extends AttemptLifecycleError {
  constructor(message: string) {
    super('INVALID_ATTEMPT_INPUT', message);
    this.name = 'InvalidAttemptInputError';
  }
}
