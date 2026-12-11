import {
  AuthSessionError,
  evaluateConsentActivationEligibility,
  evaluateCredentialLoginEligibility,
  normalizeUsername,
  recordFailedPinAttempt,
  validateAuthSession,
  validateUsername,
  type AccountStatus,
  type AuthSession,
  type ConsentLegalAssuranceLevel,
  type ConsentRecord,
  type IdentityAccount,
  type LockoutPolicy,
  type SessionKind,
  type SessionRevocationReason,
  type StudentCredentialState,
  type UserRoleType,
} from '@/src/domain/identity';
import { hashPin, verifyPinAgainstDummyHash, verifyPinHash } from '@/src/infrastructure/auth/pinHasher';
import {
  deriveRateLimitBucketKey,
  generateOpaqueSessionToken,
  hashSessionToken,
} from '@/src/infrastructure/auth/sessionTokens';
import { isProvisionalOnboardingEnabled } from '@/src/application/services/provisionalOnboardingFlag';
import type {
  StudentCredentialSummaryDto,
  StudentLogoutResultDto,
  StudentPrincipalDto,
  StudentSessionIssueDto,
  StudentSessionValidationDto,
  StudentUnlockSummaryDto,
} from '@/src/application/dto/studentAuth';

export class RateLimitExceededError extends Error {
  constructor(
    message: string,
    public readonly retryAfterSeconds: number
  ) {
    super(message);
    this.name = 'RateLimitExceededError';
  }
}

export class StudentAuthForbiddenError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StudentAuthForbiddenError';
  }
}

export class StudentCredentialConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StudentCredentialConflictError';
  }
}

export class StudentInvalidCredentialsError extends Error {
  constructor(message = 'Invalid username or PIN.') {
    super(message);
    this.name = 'StudentInvalidCredentialsError';
  }
}

export class StudentLockoutError extends Error {
  constructor(
    message: string,
    public readonly lockedUntil: string | null = null
  ) {
    super(message);
    this.name = 'StudentLockoutError';
  }
}

export class StudentPinResetRequiredError extends Error {
  constructor(message = 'Guardian PIN reset is required before signing in.') {
    super(message);
    this.name = 'StudentPinResetRequiredError';
  }
}

export class StudentSessionInvalidError extends Error {
  constructor(message = 'Student authentication session is invalid or expired.') {
    super(message);
    this.name = 'StudentSessionInvalidError';
  }
}

export class InvalidStudentAuthInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidStudentAuthInputError';
  }
}

export interface RateLimitWindowConfig {
  readonly maxAttempts: number;
  readonly windowSeconds: number;
  readonly blockSeconds: number;
}

export interface StudentRateLimitPolicy {
  readonly perIp: RateLimitWindowConfig;
  readonly perAccount: RateLimitWindowConfig;
  readonly perPair?: RateLimitWindowConfig;
}

export interface StoredStudentAuthBundle {
  readonly account: IdentityAccount;
  readonly roles: readonly UserRoleType[];
  readonly consents: readonly ConsentRecord[];
  readonly credential: StudentCredentialState;
  readonly pinHash: string;
}

export interface StudentSessionBundle {
  readonly session: AuthSession;
  readonly account: IdentityAccount;
  readonly roles: readonly UserRoleType[];
  readonly consents: readonly ConsentRecord[];
}

export interface StudentAuthRepository {
  consumeRateLimitTx(input: {
    readonly bucketKey: string;
    readonly maxAttempts: number;
    readonly windowSeconds: number;
    readonly blockSeconds: number;
  }): Promise<{
    readonly allowed: boolean;
    readonly remainingAttempts: number;
    readonly retryAfterSeconds: number;
  }>;

  setStudentCredentialsTx(input: {
    readonly guardianUserId: string;
    readonly studentUserId: string;
    readonly username: string;
    readonly pinHash: string;
    readonly pinResetRequired: boolean;
    readonly activateIfPending: boolean;
    readonly allowProvisional: boolean;
  }): Promise<{
    readonly credential: StudentCredentialState;
    readonly revokedSessionCount: number;
    readonly accountStatus?: AccountStatus;
  }>;

  guardianUnlockStudentTx(input: {
    readonly guardianUserId: string;
    readonly studentUserId: string;
  }): Promise<StudentCredentialState>;

  findStudentAuthBundleByUsername(username: string): Promise<StoredStudentAuthBundle | null>;

  recordLoginFailureTx(input: {
    readonly studentUserId: string;
    readonly nextFailedAttempts: number;
    readonly lockedUntil: string | null;
    readonly maxFailedAttempts: number;
    readonly lockoutMinutes: number;
  }): Promise<
    | {
        readonly failedPinAttempts: number;
        readonly lockedUntil: string | null;
        readonly isLocked: boolean;
      }
    | void
  >;

  issueStudentSessionTx(input: {
    readonly studentUserId: string;
    readonly sessionKind: Extract<SessionKind, 'student_web' | 'student_mobile_future'>;
    readonly tokenHash: string;
    readonly ttlMinutes: number;
    readonly deviceLabel?: string | null;
    readonly allowProvisional: boolean;
  }): Promise<AuthSession>;

  validateStudentSessionByHashTx(input: {
    readonly tokenHash: string;
    readonly allowProvisional: boolean;
  }): Promise<StudentSessionBundle | null>;

  rotateStudentSessionTx(input: {
    readonly oldTokenHash: string;
    readonly newTokenHash: string;
    readonly ttlMinutes: number;
    readonly deviceLabel?: string | null;
    readonly allowProvisional: boolean;
  }): Promise<StudentSessionBundle>;

  revokeStudentSessionByHashTx(input: {
    readonly tokenHash: string;
    readonly reason?: SessionRevocationReason;
  }): Promise<{
    readonly sessionRevoked: boolean;
    readonly alreadyExpiredOrRevoked: boolean;
  }>;
}

export interface StudentAuthServiceOptions {
  readonly provisionalOnboardingEnabled?: boolean | (() => boolean);
  readonly nowProvider?: () => string;
  readonly sessionTtlMinutes?: number;
  readonly lockoutPolicy?: LockoutPolicy;
  readonly rateLimitPolicy?: StudentRateLimitPolicy;
}

export interface GuardianSetStudentCredentialsInput {
  readonly guardianUserId: string;
  readonly emailVerified: boolean;
  readonly studentUserId: string;
  readonly username: string;
  readonly pin: string;
  readonly pinResetRequired?: boolean;
}

export interface GuardianUnlockStudentInput {
  readonly guardianUserId: string;
  readonly emailVerified: boolean;
  readonly studentUserId: string;
}

export interface StudentPinLoginInput {
  readonly username: string;
  readonly pin: string;
  readonly clientIp: string;
  readonly sessionKind?: Extract<SessionKind, 'student_web' | 'student_mobile_future'>;
  readonly deviceLabel?: string | null;
}

const DEFAULT_SESSION_TTL_MINUTES = 120;
const DEFAULT_LOCKOUT_POLICY: LockoutPolicy = {
  maxFailedAttempts: 5,
  lockoutMinutes: 15,
};
const DEFAULT_RATE_LIMIT_POLICY: StudentRateLimitPolicy = {
  perIp: { maxAttempts: 20, windowSeconds: 60, blockSeconds: 300 },
  perAccount: { maxAttempts: 10, windowSeconds: 60, blockSeconds: 300 },
};

function toStudentPrincipalDto(
  account: IdentityAccount,
  roles: readonly UserRoleType[]
): StudentPrincipalDto {
  return {
    id: account.id,
    accountType: 'student',
    displayName: account.displayName,
    targetClass: account.targetClass,
    accountStatus: account.accountStatus,
    roles: [...roles],
  };
}

export class StudentAuthService {
  private readonly provisionalSetting: boolean | (() => boolean);
  private readonly nowProvider: () => string;
  private readonly sessionTtlMinutes: number;
  private readonly lockoutPolicy: LockoutPolicy;
  private readonly rateLimitPolicy: StudentRateLimitPolicy;

  constructor(
    private readonly repo: StudentAuthRepository,
    options: StudentAuthServiceOptions = {}
  ) {
    this.provisionalSetting =
      options.provisionalOnboardingEnabled ??
      (() => isProvisionalOnboardingEnabled());
    this.nowProvider = options.nowProvider ?? (() => new Date().toISOString());
    this.sessionTtlMinutes = options.sessionTtlMinutes ?? DEFAULT_SESSION_TTL_MINUTES;
    this.lockoutPolicy = options.lockoutPolicy ?? DEFAULT_LOCKOUT_POLICY;
    this.rateLimitPolicy = options.rateLimitPolicy ?? DEFAULT_RATE_LIMIT_POLICY;
  }

  private isProvisionalAllowed(): boolean {
    return typeof this.provisionalSetting === 'function'
      ? this.provisionalSetting()
      : this.provisionalSetting;
  }

  private requiredAssuranceLevel(): ConsentLegalAssuranceLevel {
    return this.isProvisionalAllowed() ? 'provisional_non_statutory' : 'statutory_dpdp_verified';
  }

  private assertActiveEligibleStudent(
    account: IdentityAccount,
    roles: readonly UserRoleType[],
    consents: readonly ConsentRecord[]
  ): void {
    if (account.accountType !== 'student' || !roles.includes('student')) {
      throw new StudentAuthForbiddenError('Student role assignment is required.');
    }

    if (account.accountStatus !== 'active') {
      throw new StudentAuthForbiddenError(
        `Student account is not active (status: "${account.accountStatus}").`
      );
    }

    const decision = evaluateConsentActivationEligibility({
      studentAccount: account,
      consentRecords: consents,
      requiredAssuranceLevel: this.requiredAssuranceLevel(),
    });

    if (!decision.eligible) {
      throw new StudentAuthForbiddenError(
        `Student consent verification gate blocked access (${decision.reason}).`
      );
    }
  }

  private async enforceLoginRateLimits(normalizedUsername: string, clientIp: string): Promise<void> {
    const cleanIp = typeof clientIp === 'string' && clientIp.trim().length > 0 ? clientIp.trim() : 'unknown';

    const ipKey = deriveRateLimitBucketKey('ip', cleanIp);
    const ipResult = await this.repo.consumeRateLimitTx({
      bucketKey: ipKey,
      ...this.rateLimitPolicy.perIp,
    });
    if (!ipResult.allowed) {
      throw new RateLimitExceededError(
        'Too many sign-in attempts from this network. Please wait before trying again.',
        ipResult.retryAfterSeconds
      );
    }

    const acctIdentifier = normalizedUsername.length > 0 ? normalizedUsername : '__empty__';
    const acctKey = deriveRateLimitBucketKey('acct', acctIdentifier);
    const acctResult = await this.repo.consumeRateLimitTx({
      bucketKey: acctKey,
      ...this.rateLimitPolicy.perAccount,
    });
    if (!acctResult.allowed) {
      throw new RateLimitExceededError(
        'Too many sign-in attempts for this account. Please wait before trying again.',
        acctResult.retryAfterSeconds
      );
    }

    if (this.rateLimitPolicy.perPair) {
      const pairKey = deriveRateLimitBucketKey('pair', `${cleanIp}|${acctIdentifier}`);
      const pairResult = await this.repo.consumeRateLimitTx({
        bucketKey: pairKey,
        ...this.rateLimitPolicy.perPair,
      });
      if (!pairResult.allowed) {
        throw new RateLimitExceededError(
          'Too many sign-in attempts. Please wait before trying again.',
          pairResult.retryAfterSeconds
        );
      }
    }
  }

  /**
   * Provisions or resets a linked student's normalized username + Argon2id PIN hash.
   * Immediately revokes existing student sessions on PIN updates without altering active exam attempts.
   */
  async guardianSetStudentCredentials(
    input: GuardianSetStudentCredentialsInput
  ): Promise<StudentCredentialSummaryDto> {
    if (!input.emailVerified) {
      throw new StudentAuthForbiddenError(
        'Verified guardian email is required to manage student credentials.'
      );
    }
    if (!input.guardianUserId?.trim() || !input.studentUserId?.trim()) {
      throw new InvalidStudentAuthInputError('Guardian and student identifiers are required.');
    }

    const canonicalUsername = validateUsername(input.username);
    const pinHash = await hashPin(input.pin);
    const allowProvisional = this.isProvisionalAllowed();

    const result = await this.repo.setStudentCredentialsTx({
      guardianUserId: input.guardianUserId.trim(),
      studentUserId: input.studentUserId.trim(),
      username: canonicalUsername,
      pinHash,
      pinResetRequired: Boolean(input.pinResetRequired),
      activateIfPending: true,
      allowProvisional,
    });

    return {
      studentUserId: result.credential.studentUserId,
      username: result.credential.username,
      pinUpdatedAt: result.credential.pinUpdatedAt,
      pinResetRequired: result.credential.pinResetRequired,
      revokedSessionCount: result.revokedSessionCount,
      accountStatus: result.accountStatus,
    };
  }

  /**
   * Unlocks a temporarily locked-out student credential on verified guardian authorization.
   */
  async guardianUnlockStudent(
    input: GuardianUnlockStudentInput
  ): Promise<StudentUnlockSummaryDto> {
    if (!input.emailVerified) {
      throw new StudentAuthForbiddenError(
        'Verified guardian email is required to unlock student sign-in.'
      );
    }
    if (!input.guardianUserId?.trim() || !input.studentUserId?.trim()) {
      throw new InvalidStudentAuthInputError('Guardian and student identifiers are required.');
    }

    const credential = await this.repo.guardianUnlockStudentTx({
      guardianUserId: input.guardianUserId.trim(),
      studentUserId: input.studentUserId.trim(),
    });

    return {
      studentUserId: credential.studentUserId,
      username: credential.username,
      pinResetRequired: credential.pinResetRequired,
      failedPinAttempts: credential.failedPinAttempts,
      lockedUntil: credential.lockedUntil,
    };
  }

  /**
   * Authenticates a student via username + PIN with HMAC rate limiting, dummy Argon2id execution
   * for unknown usernames, lockout tracking, and consent revalidation.
   */
  async loginWithPin(input: StudentPinLoginInput): Promise<StudentSessionIssueDto> {
    const sessionKind = input.sessionKind ?? 'student_web';
    if (sessionKind !== 'student_web' && sessionKind !== 'student_mobile_future') {
      throw new InvalidStudentAuthInputError('Unsupported student session kind.');
    }

    let normalizedUsername = '';
    try {
      normalizedUsername = normalizeUsername(input.username);
    } catch {
      normalizedUsername = '';
    }

    await this.enforceLoginRateLimits(normalizedUsername, input.clientIp);

    if (normalizedUsername.length === 0 || typeof input.pin !== 'string' || input.pin.length === 0) {
      await verifyPinAgainstDummyHash(input.pin);
      throw new StudentInvalidCredentialsError('Invalid username or PIN.');
    }

    const bundle = await this.repo.findStudentAuthBundleByUsername(normalizedUsername);
    if (!bundle) {
      await verifyPinAgainstDummyHash(input.pin);
      throw new StudentInvalidCredentialsError('Invalid username or PIN.');
    }

    const now = this.nowProvider();
    const preCheckEligibility = evaluateCredentialLoginEligibility(bundle.credential, now);
    if (preCheckEligibility.reason === 'ACCOUNT_LOCKED') {
      await verifyPinAgainstDummyHash(input.pin);
      throw new StudentLockoutError(
        'Student sign-in is temporarily locked due to repeated failed PIN attempts.',
        preCheckEligibility.lockedUntil
      );
    }

    const pinValid = await verifyPinHash(input.pin, bundle.pinHash);
    if (!pinValid) {
      const failureOutcome = recordFailedPinAttempt(
        bundle.credential,
        now,
        this.lockoutPolicy
      );
      const persisted = await this.repo.recordLoginFailureTx({
        studentUserId: bundle.account.id,
        nextFailedAttempts: failureOutcome.credential.failedPinAttempts,
        lockedUntil: failureOutcome.lockedUntil,
        maxFailedAttempts: this.lockoutPolicy.maxFailedAttempts,
        lockoutMinutes: this.lockoutPolicy.lockoutMinutes,
      });

      const isLocked = persisted ? persisted.isLocked : failureOutcome.isLocked;
      const lockedUntil = persisted ? persisted.lockedUntil : failureOutcome.lockedUntil;
      if (isLocked) {
        throw new StudentLockoutError(
          'Student sign-in is temporarily locked due to repeated failed PIN attempts.',
          lockedUntil
        );
      }
      throw new StudentInvalidCredentialsError('Invalid username or PIN.');
    }

    if (preCheckEligibility.reason === 'PIN_RESET_REQUIRED') {
      throw new StudentPinResetRequiredError();
    }
    if (preCheckEligibility.reason === 'CREDENTIAL_UNSET') {
      throw new StudentInvalidCredentialsError('Invalid username or PIN.');
    }

    this.assertActiveEligibleStudent(bundle.account, bundle.roles, bundle.consents);

    const rawSessionToken = generateOpaqueSessionToken();
    const tokenHash = hashSessionToken(rawSessionToken);
    const issued = await this.repo.issueStudentSessionTx({
      studentUserId: bundle.account.id,
      sessionKind,
      tokenHash,
      ttlMinutes: this.sessionTtlMinutes,
      deviceLabel: input.deviceLabel ?? null,
      allowProvisional: this.isProvisionalAllowed(),
    });

    return {
      rawSessionToken,
      expiresAt: issued.expiresAt,
      student: toStudentPrincipalDto(bundle.account, bundle.roles),
    };
  }

  /**
   * Validates an opaque student session token on protected requests, revalidating
   * session expiry/revocation, active student account status, role, and parental consent.
   */
  async validateStudentSession(rawSessionToken: string): Promise<StudentSessionValidationDto> {
    if (typeof rawSessionToken !== 'string' || rawSessionToken.trim().length === 0) {
      throw new StudentSessionInvalidError();
    }

    const tokenHash = hashSessionToken(rawSessionToken);
    const bundle = await this.repo.validateStudentSessionByHashTx({
      tokenHash,
      allowProvisional: this.isProvisionalAllowed(),
    });

    if (!bundle) {
      throw new StudentSessionInvalidError();
    }

    try {
      validateAuthSession({
        session: bundle.session,
        now: this.nowProvider(),
        expectedSessionKinds: ['student_web', 'student_mobile_future'],
        expectedAccountTypes: ['student'],
      });
    } catch (err) {
      if (err instanceof AuthSessionError) {
        throw new StudentSessionInvalidError(err.message);
      }
      throw err;
    }

    this.assertActiveEligibleStudent(bundle.account, bundle.roles, bundle.consents);

    return {
      sessionId: bundle.session.id,
      sessionKind: bundle.session.sessionKind,
      issuedAt: bundle.session.issuedAt,
      expiresAt: bundle.session.expiresAt,
      lastSeenAt: bundle.session.lastSeenAt,
      deviceLabel: bundle.session.deviceLabel,
      student: toStudentPrincipalDto(bundle.account, bundle.roles),
    };
  }

  /**
   * Atomically rotates a student authentication session token, invalidating the old token digest
   * and blocking replay attempts.
   */
  async rotateStudentSession(
    rawSessionToken: string,
    deviceLabel?: string | null
  ): Promise<StudentSessionIssueDto> {
    if (typeof rawSessionToken !== 'string' || rawSessionToken.trim().length === 0) {
      throw new StudentSessionInvalidError();
    }

    const oldTokenHash = hashSessionToken(rawSessionToken);
    const newRawSessionToken = generateOpaqueSessionToken();
    const newTokenHash = hashSessionToken(newRawSessionToken);

    const bundle = await this.repo.rotateStudentSessionTx({
      oldTokenHash,
      newTokenHash,
      ttlMinutes: this.sessionTtlMinutes,
      deviceLabel: deviceLabel ?? null,
      allowProvisional: this.isProvisionalAllowed(),
    });

    try {
      validateAuthSession({
        session: bundle.session,
        now: this.nowProvider(),
        expectedSessionKinds: ['student_web', 'student_mobile_future'],
        expectedAccountTypes: ['student'],
      });
    } catch (err) {
      if (err instanceof AuthSessionError) {
        throw new StudentSessionInvalidError(err.message);
      }
      throw err;
    }

    this.assertActiveEligibleStudent(bundle.account, bundle.roles, bundle.consents);

    return {
      rawSessionToken: newRawSessionToken,
      expiresAt: bundle.session.expiresAt,
      student: toStudentPrincipalDto(bundle.account, bundle.roles),
    };
  }

  /**
   * Revokes a student session by its HMAC digest during logout.
   */
  async logoutStudentSession(rawSessionToken: string): Promise<StudentLogoutResultDto> {
    if (typeof rawSessionToken !== 'string' || rawSessionToken.trim().length === 0) {
      return {
        signedOut: true,
        sessionRevoked: false,
        alreadyExpiredOrRevoked: false,
      };
    }

    const tokenHash = hashSessionToken(rawSessionToken);
    const result = await this.repo.revokeStudentSessionByHashTx({
      tokenHash,
      reason: 'LOGOUT',
    });

    return {
      signedOut: true,
      sessionRevoked: result.sessionRevoked,
      alreadyExpiredOrRevoked: result.alreadyExpiredOrRevoked,
    };
  }
}
