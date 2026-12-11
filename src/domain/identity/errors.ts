export type IdentityDomainErrorCode =
  | 'INVALID_IDENTITY_INPUT'
  | 'INVALID_RELATIONSHIP'
  | 'DUPLICATE_ACTIVE_RELATIONSHIP'
  | 'INVALID_CONSENT_TRANSITION'
  | 'INSUFFICIENT_CONSENT_ASSURANCE'
  | 'INVALID_USERNAME'
  | 'INVALID_PIN_POLICY'
  | 'CREDENTIAL_LOCKED'
  | 'PIN_RESET_REQUIRED'
  | 'SESSION_EXPIRED'
  | 'SESSION_REVOKED'
  | 'SESSION_TYPE_MISMATCH'
  | 'INVALID_SESSION_TRANSITION';

export class IdentityDomainError extends Error {
  readonly code: IdentityDomainErrorCode;

  constructor(code: IdentityDomainErrorCode, message: string) {
    super(message);
    this.name = 'IdentityDomainError';
    this.code = code;
  }
}

export class InvalidIdentityInputError extends IdentityDomainError {
  constructor(message: string) {
    super('INVALID_IDENTITY_INPUT', message);
    this.name = 'InvalidIdentityInputError';
  }
}

export class InvalidRelationshipError extends IdentityDomainError {
  constructor(
    code: Extract<IdentityDomainErrorCode, 'INVALID_RELATIONSHIP' | 'DUPLICATE_ACTIVE_RELATIONSHIP'>,
    message: string
  ) {
    super(code, message);
    this.name = 'InvalidRelationshipError';
  }
}

export class ConsentDomainError extends IdentityDomainError {
  constructor(
    code: Extract<IdentityDomainErrorCode, 'INVALID_CONSENT_TRANSITION' | 'INSUFFICIENT_CONSENT_ASSURANCE'>,
    message: string
  ) {
    super(code, message);
    this.name = 'ConsentDomainError';
  }
}

export class CredentialPolicyError extends IdentityDomainError {
  constructor(
    code: Extract<
      IdentityDomainErrorCode,
      'INVALID_USERNAME' | 'INVALID_PIN_POLICY' | 'CREDENTIAL_LOCKED' | 'PIN_RESET_REQUIRED'
    >,
    message: string
  ) {
    super(code, message);
    this.name = 'CredentialPolicyError';
  }
}

export class AuthSessionError extends IdentityDomainError {
  constructor(
    code: Extract<
      IdentityDomainErrorCode,
      'SESSION_EXPIRED' | 'SESSION_REVOKED' | 'SESSION_TYPE_MISMATCH' | 'INVALID_SESSION_TRANSITION'
    >,
    message: string
  ) {
    super(code, message);
    this.name = 'AuthSessionError';
  }
}
