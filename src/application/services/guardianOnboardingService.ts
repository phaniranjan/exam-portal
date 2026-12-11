import {
  sanitizeAuditMetadata,
  type AccountStatus,
  type AccountType,
  type AuthProvider,
  type ConsentRecord,
  type ConsentVerificationMethod,
  type GuardianLinkStatus,
  type RelationshipLabel,
  type UserRoleType,
} from '@/src/domain/identity';
import type {
  ConsentSummaryDto,
  GuardianProfileDto,
  ProvisionedStudentDto,
} from '@/src/application/dto/guardian';

export class GuardianForbiddenError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GuardianForbiddenError';
  }
}

export class OnboardingDisabledError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OnboardingDisabledError';
  }
}

export class GuardianNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GuardianNotFoundError';
  }
}

export class GuardianConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GuardianConflictError';
  }
}

export class InvalidGuardianInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidGuardianInputError';
  }
}

export interface GuardianAccountRecord {
  readonly id: string;
  readonly accountType: AccountType;
  readonly authProvider: AuthProvider;
  readonly externalSubjectId: string | null;
  readonly displayName: string;
  readonly targetClass?: 6 | 9 | null;
  readonly birthYear?: number | null;
  readonly accountStatus: AccountStatus;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface EnsureGuardianProfileResultRecord {
  readonly profile: GuardianAccountRecord;
  readonly roles: readonly UserRoleType[];
  readonly created: boolean;
}

export interface GuardianProvisionedStudentRecord {
  readonly studentId: string;
  readonly displayName: string;
  readonly targetClass: 6 | 9 | null;
  readonly birthYear: number | null;
  readonly accountStatus: AccountStatus;
  readonly relationshipLabel: RelationshipLabel;
  readonly linkStatus: GuardianLinkStatus;
  readonly consent: ConsentRecord;
}

export interface EnsureGuardianProfileTxInput {
  readonly preferredProfileId: string;
  readonly externalSubjectId: string;
  readonly displayName: string;
  readonly updateDisplayName: boolean;
}

export interface ProvisionStudentTxInput {
  readonly guardianUserId: string;
  readonly displayName: string;
  readonly targetClass: 6 | 9 | null;
  readonly birthYear: number | null;
  readonly relationshipLabel: RelationshipLabel;
  readonly consentVersion: string;
  readonly verificationMethod: Extract<
    ConsentVerificationMethod,
    'email_possession_attestation' | 'statutory_dpdp_pending'
  >;
  readonly legalAssuranceLevel: 'provisional_non_statutory';
  readonly evidenceMetadata: Readonly<Record<string, unknown>>;
}

export interface CaptureProvisionalConsentTxInput {
  readonly guardianUserId: string;
  readonly studentUserId: string;
  readonly consentVersion: string;
  readonly verificationMethod: Extract<
    ConsentVerificationMethod,
    'email_possession_attestation' | 'statutory_dpdp_pending'
  >;
  readonly legalAssuranceLevel: 'provisional_non_statutory';
  readonly evidenceMetadata: Readonly<Record<string, unknown>>;
}

export interface WithdrawChildConsentTxInput {
  readonly guardianUserId: string;
  readonly studentUserId: string;
  readonly reason?: string;
}

export interface GuardianOnboardingRepository {
  ensureGuardianProfileTx(
    input: EnsureGuardianProfileTxInput
  ): Promise<EnsureGuardianProfileResultRecord>;
  getGuardianProfile(
    guardianUserId: string
  ): Promise<{ readonly profile: GuardianAccountRecord; readonly roles: readonly UserRoleType[] } | null>;
  listLinkedStudents(
    guardianUserId: string
  ): Promise<readonly GuardianProvisionedStudentRecord[]>;
  provisionStudentTx(
    input: ProvisionStudentTxInput
  ): Promise<GuardianProvisionedStudentRecord>;
  captureProvisionalConsentTx(
    input: CaptureProvisionalConsentTxInput
  ): Promise<ConsentRecord>;
  withdrawChildConsentTx(
    input: WithdrawChildConsentTxInput
  ): Promise<ConsentRecord>;
}

export interface GuardianOnboardingServiceOptions {
  /**
   * Public student onboarding remains disabled by default until OD-PRD-01 statutory DPDP
   * legal sign-off is completed. Set true only in gated dev/staging/test environments.
   */
  readonly provisionalOnboardingEnabled?: boolean;
}

export interface EnsureVerifiedGuardianInput {
  readonly authUserId: string;
  readonly emailVerified: boolean;
  readonly displayName?: string;
  readonly updateDisplayName?: boolean;
}

export interface ProvisionStudentRequestInput {
  readonly guardianUserId: string;
  readonly emailVerified: boolean;
  readonly displayName: string;
  readonly targetClass?: number | null;
  readonly birthYear?: number | null;
  readonly relationshipLabel: string;
  readonly consentVersion: string;
  readonly verificationMethod: string;
  readonly legalAssuranceLevel?: string;
  readonly evidenceMetadata?: Readonly<Record<string, unknown>>;
}

export interface CaptureProvisionalConsentRequestInput {
  readonly guardianUserId: string;
  readonly emailVerified: boolean;
  readonly studentUserId: string;
  readonly consentVersion: string;
  readonly verificationMethod: string;
  readonly legalAssuranceLevel?: string;
  readonly evidenceMetadata?: Readonly<Record<string, unknown>>;
}

export interface WithdrawChildConsentRequestInput {
  readonly guardianUserId: string;
  readonly emailVerified: boolean;
  readonly studentUserId: string;
  readonly reason?: string;
}

const PROVISIONAL_METHODS = new Set<string>([
  'email_possession_attestation',
  'statutory_dpdp_pending',
]);

function assertVerifiedEmail(emailVerified: boolean): void {
  if (!emailVerified) {
    throw new GuardianForbiddenError(
      'Guardian email verification is required before onboarding or managing child profiles.'
    );
  }
}

function assertNonEmptyId(value: string, fieldName: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new InvalidGuardianInputError(`${fieldName} is required.`);
  }
  return value.trim();
}

function validateDisplayName(raw: string | undefined, required: boolean): string {
  if (raw === undefined || raw.trim().length === 0) {
    if (required) {
      throw new InvalidGuardianInputError('displayName must be between 1 and 100 characters.');
    }
    return 'Guardian';
  }
  const trimmed = raw.trim();
  if (trimmed.length > 100) {
    throw new InvalidGuardianInputError('displayName must not exceed 100 characters.');
  }
  return trimmed;
}

function validateProvisionalConsentArgs(
  consentVersion: string,
  verificationMethod: string,
  legalAssuranceLevel: string | undefined,
  evidenceMetadata?: Readonly<Record<string, unknown>>
): {
  consentVersion: string;
  verificationMethod: 'email_possession_attestation' | 'statutory_dpdp_pending';
  legalAssuranceLevel: 'provisional_non_statutory';
  evidenceMetadata: Readonly<Record<string, unknown>>;
} {
  const normalizedVersion = assertNonEmptyId(consentVersion, 'consentVersion');

  if (
    verificationMethod === 'statutory_dpdp_verified' ||
    legalAssuranceLevel === 'statutory_dpdp_verified'
  ) {
    throw new GuardianForbiddenError(
      'Statutory DPDP verification cannot be claimed in Phase 2.2 provisional onboarding; OD-PRD-01 legal approval is required.'
    );
  }

  if (!PROVISIONAL_METHODS.has(verificationMethod)) {
    throw new InvalidGuardianInputError(
      'verificationMethod must be "email_possession_attestation" or "statutory_dpdp_pending".'
    );
  }

  if (legalAssuranceLevel !== undefined && legalAssuranceLevel !== 'provisional_non_statutory') {
    throw new GuardianForbiddenError(
      'Only provisional_non_statutory legalAssuranceLevel is permitted in Phase 2.2.'
    );
  }

  let sanitizedMetadata: Readonly<Record<string, unknown>>;
  try {
    sanitizedMetadata = sanitizeAuditMetadata(evidenceMetadata);
  } catch (err) {
    throw new InvalidGuardianInputError(
      err instanceof Error ? err.message : 'Invalid consent evidence metadata.'
    );
  }

  return {
    consentVersion: normalizedVersion,
    verificationMethod: verificationMethod as
      | 'email_possession_attestation'
      | 'statutory_dpdp_pending',
    legalAssuranceLevel: 'provisional_non_statutory',
    evidenceMetadata: sanitizedMetadata,
  };
}

function toGuardianProfileDto(
  profile: GuardianAccountRecord,
  roles: readonly UserRoleType[]
): GuardianProfileDto {
  if (profile.accountType !== 'guardian') {
    throw new GuardianForbiddenError('Account does not belong to a guardian profile.');
  }
  return {
    id: profile.id,
    accountType: 'guardian',
    displayName: profile.displayName,
    accountStatus: profile.accountStatus,
    roles,
    emailVerified: true,
    createdAt: profile.createdAt,
    updatedAt: profile.updatedAt,
  };
}

function toConsentSummaryDto(consent: ConsentRecord): ConsentSummaryDto {
  return {
    id: consent.id,
    studentUserId: consent.studentUserId,
    guardianUserId: consent.guardianUserId,
    consentVersion: consent.consentVersion,
    verificationMethod: consent.verificationMethod,
    legalAssuranceLevel: consent.legalAssuranceLevel,
    consentStatus: consent.consentStatus,
    grantedAt: consent.grantedAt,
    withdrawnAt: consent.withdrawnAt,
    withdrawalReason: consent.withdrawalReason,
  };
}

function toProvisionedStudentDto(
  record: GuardianProvisionedStudentRecord
): ProvisionedStudentDto {
  return {
    id: record.studentId,
    displayName: record.displayName,
    targetClass: record.targetClass,
    birthYear: record.birthYear,
    accountStatus: record.accountStatus,
    relationshipLabel: record.relationshipLabel,
    linkStatus: record.linkStatus,
    consent: toConsentSummaryDto(record.consent),
  };
}

export class GuardianOnboardingService {
  private readonly provisionalOnboardingEnabled: boolean;

  constructor(
    private readonly repo: GuardianOnboardingRepository,
    options: GuardianOnboardingServiceOptions = {}
  ) {
    this.provisionalOnboardingEnabled = options.provisionalOnboardingEnabled ?? false;
  }

  private assertProvisionalOnboardingEnabled(): void {
    if (!this.provisionalOnboardingEnabled) {
      throw new OnboardingDisabledError(
        'Public student onboarding is disabled pending OD-PRD-01 statutory DPDP legal sign-off.'
      );
    }
  }

  async ensureVerifiedGuardianProfile(
    input: EnsureVerifiedGuardianInput
  ): Promise<GuardianProfileDto & { readonly created: boolean }> {
    assertVerifiedEmail(input.emailVerified);
    const authUserId = assertNonEmptyId(input.authUserId, 'authUserId');
    const displayName = validateDisplayName(input.displayName, false);

    const res = await this.repo.ensureGuardianProfileTx({
      preferredProfileId: authUserId,
      externalSubjectId: authUserId,
      displayName,
      updateDisplayName: input.updateDisplayName ?? false,
    });

    if (res.profile.accountType !== 'guardian' || !res.roles.includes('guardian')) {
      throw new GuardianForbiddenError('Caller does not hold an active guardian profile and role.');
    }

    return {
      ...toGuardianProfileDto(res.profile, res.roles),
      created: res.created,
    };
  }

  async getVerifiedGuardianProfile(
    guardianUserId: string,
    emailVerified: boolean
  ): Promise<GuardianProfileDto> {
    assertVerifiedEmail(emailVerified);
    const normalizedId = assertNonEmptyId(guardianUserId, 'guardianUserId');
    const found = await this.repo.getGuardianProfile(normalizedId);
    if (!found) {
      throw new GuardianNotFoundError('Guardian profile has not been initialized.');
    }
    if (
      found.profile.accountType !== 'guardian' ||
      found.profile.accountStatus !== 'active' ||
      !found.roles.includes('guardian')
    ) {
      throw new GuardianForbiddenError('Active guardian account and guardian role are required.');
    }
    return toGuardianProfileDto(found.profile, found.roles);
  }

  async listStudents(
    guardianUserId: string,
    emailVerified: boolean
  ): Promise<readonly ProvisionedStudentDto[]> {
    await this.getVerifiedGuardianProfile(guardianUserId, emailVerified);
    const students = await this.repo.listLinkedStudents(guardianUserId.trim());
    return students.map(toProvisionedStudentDto);
  }

  async provisionStudent(
    input: ProvisionStudentRequestInput
  ): Promise<ProvisionedStudentDto> {
    assertVerifiedEmail(input.emailVerified);
    this.assertProvisionalOnboardingEnabled();
    const guardian = await this.getVerifiedGuardianProfile(
      input.guardianUserId,
      input.emailVerified
    );

    const displayName = validateDisplayName(input.displayName, true);
    const targetClass = input.targetClass ?? null;
    if (targetClass !== null && targetClass !== 6 && targetClass !== 9) {
      throw new InvalidGuardianInputError('targetClass must be 6, 9, or null.');
    }

    const birthYear = input.birthYear ?? null;
    if (
      birthYear !== null &&
      (!Number.isInteger(birthYear) || birthYear < 1900 || birthYear > 2100)
    ) {
      throw new InvalidGuardianInputError('birthYear must be a valid integer year between 1900 and 2100.');
    }

    if (
      input.relationshipLabel !== 'parent' &&
      input.relationshipLabel !== 'legal_guardian'
    ) {
      throw new InvalidGuardianInputError(
        'relationshipLabel must be "parent" or "legal_guardian".'
      );
    }

    const consent = validateProvisionalConsentArgs(
      input.consentVersion,
      input.verificationMethod,
      input.legalAssuranceLevel,
      input.evidenceMetadata
    );

    const created = await this.repo.provisionStudentTx({
      guardianUserId: guardian.id,
      displayName,
      targetClass,
      birthYear,
      relationshipLabel: input.relationshipLabel,
      consentVersion: consent.consentVersion,
      verificationMethod: consent.verificationMethod,
      legalAssuranceLevel: consent.legalAssuranceLevel,
      evidenceMetadata: consent.evidenceMetadata,
    });

    return toProvisionedStudentDto(created);
  }

  async captureProvisionalConsent(
    input: CaptureProvisionalConsentRequestInput
  ): Promise<ConsentSummaryDto> {
    assertVerifiedEmail(input.emailVerified);
    this.assertProvisionalOnboardingEnabled();
    const guardian = await this.getVerifiedGuardianProfile(
      input.guardianUserId,
      input.emailVerified
    );
    const studentUserId = assertNonEmptyId(input.studentUserId, 'studentUserId');

    const consent = validateProvisionalConsentArgs(
      input.consentVersion,
      input.verificationMethod,
      input.legalAssuranceLevel,
      input.evidenceMetadata
    );

    const captured = await this.repo.captureProvisionalConsentTx({
      guardianUserId: guardian.id,
      studentUserId,
      consentVersion: consent.consentVersion,
      verificationMethod: consent.verificationMethod,
      legalAssuranceLevel: consent.legalAssuranceLevel,
      evidenceMetadata: consent.evidenceMetadata,
    });

    return toConsentSummaryDto(captured);
  }

  async withdrawChildConsent(
    input: WithdrawChildConsentRequestInput
  ): Promise<ConsentSummaryDto> {
    assertVerifiedEmail(input.emailVerified);
    const guardian = await this.getVerifiedGuardianProfile(
      input.guardianUserId,
      input.emailVerified
    );
    const studentUserId = assertNonEmptyId(input.studentUserId, 'studentUserId');
    const reason =
      typeof input.reason === 'string' && input.reason.trim().length > 0
        ? input.reason.trim()
        : undefined;

    const withdrawn = await this.repo.withdrawChildConsentTx({
      guardianUserId: guardian.id,
      studentUserId,
      reason,
    });

    return toConsentSummaryDto(withdrawn);
  }
}
