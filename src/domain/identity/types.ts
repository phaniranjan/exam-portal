export type TimestampInput = string | Date;

export type AccountType = 'guardian' | 'student' | 'staff';

export type AuthProvider = 'supabase_auth' | 'local_pin' | 'future_school_sso';

export type AccountStatus = 'pending_consent' | 'active' | 'suspended' | 'deactivated' | 'erased';

export type UserRoleType = 'student' | 'guardian' | 'admin' | 'content_manager' | 'reviewer';

export type RelationshipLabel = 'parent' | 'legal_guardian';

export type GuardianLinkStatus = 'active' | 'unlinked' | 'revoked';

export type ConsentVerificationMethod =
  | 'email_possession_attestation'
  | 'statutory_dpdp_pending'
  | 'statutory_dpdp_verified';

export type ConsentLegalAssuranceLevel = 'provisional_non_statutory' | 'statutory_dpdp_verified';

export type ConsentStatus = 'granted' | 'withdrawn';

export type SessionKind = 'guardian_web' | 'student_web' | 'student_mobile_future';

export type SessionRevocationReason =
  | 'LOGOUT'
  | 'PIN_RESET'
  | 'CONSENT_WITHDRAWN'
  | 'DEACTIVATED'
  | 'DEVICE_REVOKED'
  | 'ADMIN_ACTION'
  | 'EXPIRED';

export type AccountRecoveryEventType =
  | 'PIN_RESET'
  | 'UNLOCK'
  | 'DEACTIVATED'
  | 'REACTIVATED'
  | 'CONSENT_GRANTED'
  | 'CONSENT_WITHDRAWN'
  | 'ERASURE_REQUESTED'
  | 'ERASURE_COMPLETED';

export interface IdentityAccount {
  readonly id: string;
  readonly accountType: AccountType;
  readonly authProvider: AuthProvider;
  readonly externalSubjectId: string | null;
  readonly displayName: string;
  readonly targetClass: 6 | 9 | null;
  readonly birthYear: number | null;
  readonly accountStatus: AccountStatus;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface GuardianStudentLink {
  readonly id: string;
  readonly guardianUserId: string;
  readonly studentUserId: string;
  readonly relationshipLabel: RelationshipLabel;
  readonly status: GuardianLinkStatus;
  readonly linkedAt: string;
  readonly revokedAt: string | null;
}

export interface CreateGuardianStudentLinkInput {
  readonly id: string;
  readonly guardianAccount: Pick<IdentityAccount, 'id' | 'accountType' | 'accountStatus'>;
  readonly studentAccount: Pick<IdentityAccount, 'id' | 'accountType' | 'accountStatus'>;
  readonly relationshipLabel: RelationshipLabel;
  readonly linkedAt: TimestampInput;
  readonly existingLinks?: readonly GuardianStudentLink[];
}

export interface TransitionGuardianStudentLinkInput {
  readonly link: GuardianStudentLink;
  readonly nextStatus: Extract<GuardianLinkStatus, 'unlinked' | 'revoked'>;
  readonly occurredAt: TimestampInput;
}

export interface ConsentRecord {
  readonly id: string;
  readonly studentUserId: string;
  readonly guardianUserId: string;
  readonly consentVersion: string;
  readonly verificationMethod: ConsentVerificationMethod;
  readonly legalAssuranceLevel: ConsentLegalAssuranceLevel;
  readonly consentStatus: ConsentStatus;
  readonly grantedAt: string;
  readonly withdrawnAt: string | null;
  readonly withdrawalReason: string | null;
  readonly evidenceMetadata: Readonly<Record<string, unknown>>;
}

export interface GrantParentalConsentInput {
  readonly id: string;
  readonly guardianAccount: Pick<IdentityAccount, 'id' | 'accountType' | 'accountStatus'>;
  readonly studentAccount: Pick<IdentityAccount, 'id' | 'accountType' | 'accountStatus'>;
  readonly consentVersion: string;
  readonly verificationMethod: ConsentVerificationMethod;
  readonly legalAssuranceLevel?: ConsentLegalAssuranceLevel;
  readonly grantedAt: TimestampInput;
  readonly evidenceMetadata?: Readonly<Record<string, unknown>>;
}

export interface WithdrawParentalConsentInput {
  readonly consent: ConsentRecord;
  readonly actorGuardianUserId: string;
  readonly withdrawnAt: TimestampInput;
  readonly reason?: string;
}

export interface WithdrawParentalConsentResult {
  readonly consent: ConsentRecord;
  readonly blocksActivation: true;
  readonly requiresSessionRevocation: true;
}

export interface EvaluateConsentActivationInput {
  readonly studentAccount: Pick<IdentityAccount, 'id' | 'accountType' | 'accountStatus'>;
  readonly consentRecords: readonly ConsentRecord[];
  readonly requiredAssuranceLevel: ConsentLegalAssuranceLevel;
}

export interface ConsentActivationDecision {
  readonly eligible: boolean;
  readonly reason:
    | 'ELIGIBLE'
    | 'INVALID_ACCOUNT_TYPE'
    | 'ACCOUNT_INACTIVE'
    | 'CONSENT_MISSING'
    | 'CONSENT_WITHDRAWN'
    | 'STATUTORY_CONSENT_REQUIRED';
  readonly assuranceLevel: ConsentLegalAssuranceLevel | null;
  readonly consentId: string | null;
}

export interface PinPolicyOptions {
  readonly exactLength?: number;
}

export interface PinValidationResult {
  readonly valid: true;
  readonly length: number;
}

export interface LockoutPolicy {
  readonly maxFailedAttempts: number;
  readonly lockoutMinutes: number;
}

export interface StudentCredentialState {
  readonly studentUserId: string;
  readonly username: string;
  readonly pinHashPresent: boolean;
  readonly pinUpdatedAt: string;
  readonly pinResetRequired: boolean;
  readonly failedPinAttempts: number;
  readonly lastFailedAt: string | null;
  readonly lockedUntil: string | null;
}

export interface RecordFailedPinAttemptResult {
  readonly credential: StudentCredentialState;
  readonly isLocked: boolean;
  readonly remainingAttempts: number;
  readonly lockedUntil: string | null;
}

export interface CredentialLoginEligibilityResult {
  readonly allowed: boolean;
  readonly reason:
    | 'ALLOWED'
    | 'CREDENTIAL_UNSET'
    | 'PIN_RESET_REQUIRED'
    | 'ACCOUNT_LOCKED';
  readonly lockedUntil: string | null;
}

export interface AuthSession {
  readonly id: string;
  readonly userId: string;
  readonly accountType: AccountType;
  readonly sessionKind: SessionKind;
  readonly tokenHash: string;
  readonly issuedAt: string;
  readonly expiresAt: string;
  readonly lastSeenAt: string;
  readonly revokedAt: string | null;
  readonly revokedReason: SessionRevocationReason | null;
  readonly deviceLabel: string | null;
}

export interface CreateAuthSessionInput {
  readonly id: string;
  readonly account: Pick<IdentityAccount, 'id' | 'accountType' | 'accountStatus'>;
  readonly sessionKind: SessionKind;
  readonly tokenHash: string;
  readonly issuedAt: TimestampInput;
  readonly ttlMinutes: number;
  readonly deviceLabel?: string | null;
}

export interface ValidateAuthSessionInput {
  readonly session: AuthSession;
  readonly now: TimestampInput;
  readonly expectedSessionKinds?: readonly SessionKind[];
  readonly expectedAccountTypes?: readonly AccountType[];
}

export interface RevokeAuthSessionInput {
  readonly session: AuthSession;
  readonly revokedAt: TimestampInput;
  readonly reason: SessionRevocationReason;
}

export interface AccountRecoveryEvent {
  readonly id: string;
  readonly targetUserId: string;
  readonly actorUserId: string;
  readonly eventType: AccountRecoveryEventType;
  readonly verificationContext: string;
  readonly metadata: Readonly<Record<string, unknown>>;
  readonly createdAt: string;
}

export interface CreateAccountRecoveryEventInput {
  readonly id: string;
  readonly targetUserId: string;
  readonly actorUserId: string;
  readonly eventType: AccountRecoveryEventType;
  readonly verificationContext?: string;
  readonly metadata?: Readonly<Record<string, unknown>>;
  readonly createdAt: TimestampInput;
}

