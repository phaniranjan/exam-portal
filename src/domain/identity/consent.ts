import { ConsentDomainError, InvalidIdentityInputError } from './errors';
import { assertNonEmptyString, parseTimestamp } from './time';
import type {
  ConsentActivationDecision,
  ConsentLegalAssuranceLevel,
  ConsentRecord,
  ConsentVerificationMethod,
  EvaluateConsentActivationInput,
  GrantParentalConsentInput,
  WithdrawParentalConsentInput,
  WithdrawParentalConsentResult,
} from './types';

const FORBIDDEN_EVIDENCE_KEYS = new Set([
  'pin',
  'raw_pin',
  'rawpin',
  'pin_hash',
  'otp',
  'raw_token',
  'rawtoken',
  'password',
]);

const EXPECTED_ASSURANCE_BY_METHOD: Readonly<Record<ConsentVerificationMethod, ConsentLegalAssuranceLevel>> = {
  email_possession_attestation: 'provisional_non_statutory',
  statutory_dpdp_pending: 'provisional_non_statutory',
  statutory_dpdp_verified: 'statutory_dpdp_verified',
};

function sanitizeEvidenceMetadata(
  raw?: Readonly<Record<string, unknown>>
): Readonly<Record<string, unknown>> {
  if (!raw) {
    return Object.freeze({});
  }
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new InvalidIdentityInputError('evidenceMetadata must be a plain object.');
  }
  for (const key of Object.keys(raw)) {
    if (FORBIDDEN_EVIDENCE_KEYS.has(key.toLowerCase())) {
      throw new InvalidIdentityInputError(
        `evidenceMetadata must not contain secret credential key "${key}".`
      );
    }
  }
  return Object.freeze({ ...raw });
}

/**
 * Records parental consent and enforces that provisional email-possession attestation
 * cannot claim statutory DPDP verification assurance.
 */
export function grantParentalConsent(input: GrantParentalConsentInput): ConsentRecord {
  const id = assertNonEmptyString(input.id, 'id');
  const guardianId = assertNonEmptyString(input.guardianAccount.id, 'guardianAccount.id');
  const studentId = assertNonEmptyString(input.studentAccount.id, 'studentAccount.id');
  const consentVersion = assertNonEmptyString(input.consentVersion, 'consentVersion');

  if (guardianId === studentId) {
    throw new ConsentDomainError(
      'INVALID_CONSENT_TRANSITION',
      'Guardian and student must be distinct accounts.'
    );
  }
  if (input.guardianAccount.accountType !== 'guardian') {
    throw new ConsentDomainError(
      'INVALID_CONSENT_TRANSITION',
      'Consent must be granted by a guardian account.'
    );
  }
  if (input.studentAccount.accountType !== 'student') {
    throw new ConsentDomainError(
      'INVALID_CONSENT_TRANSITION',
      'Consent records apply only to student accounts.'
    );
  }

  const expectedAssurance = EXPECTED_ASSURANCE_BY_METHOD[input.verificationMethod];
  if (!expectedAssurance) {
    throw new InvalidIdentityInputError('Unsupported consent verificationMethod.');
  }

  const assuranceLevel = input.legalAssuranceLevel ?? expectedAssurance;
  if (assuranceLevel !== expectedAssurance) {
    throw new ConsentDomainError(
      'INSUFFICIENT_CONSENT_ASSURANCE',
      `Verification method "${input.verificationMethod}" requires legalAssuranceLevel "${expectedAssurance}", not "${assuranceLevel}".`
    );
  }

  const grantedAt = parseTimestamp(input.grantedAt, 'grantedAt').iso;
  const evidenceMetadata = sanitizeEvidenceMetadata(input.evidenceMetadata);

  return Object.freeze({
    id,
    studentUserId: studentId,
    guardianUserId: guardianId,
    consentVersion,
    verificationMethod: input.verificationMethod,
    legalAssuranceLevel: assuranceLevel,
    consentStatus: 'granted',
    grantedAt,
    withdrawnAt: null,
    withdrawalReason: null,
    evidenceMetadata,
  });
}

/**
 * Withdraws an active parental consent record and signals immediate session revocation.
 */
export function withdrawParentalConsent(
  input: WithdrawParentalConsentInput
): WithdrawParentalConsentResult {
  const { consent } = input;
  const actorId = assertNonEmptyString(input.actorGuardianUserId, 'actorGuardianUserId');

  if (actorId !== consent.guardianUserId) {
    throw new ConsentDomainError(
      'INVALID_CONSENT_TRANSITION',
      'Only the granting guardian may withdraw this consent record.'
    );
  }
  if (consent.consentStatus !== 'granted') {
    throw new ConsentDomainError(
      'INVALID_CONSENT_TRANSITION',
      'Consent record has already been withdrawn.'
    );
  }

  const grantedEpoch = parseTimestamp(consent.grantedAt, 'consent.grantedAt').epochMs;
  const withdrawn = parseTimestamp(input.withdrawnAt, 'withdrawnAt');
  if (withdrawn.epochMs < grantedEpoch) {
    throw new InvalidIdentityInputError('withdrawnAt cannot be earlier than grantedAt.');
  }

  const withdrawalReason =
    typeof input.reason === 'string' && input.reason.trim().length > 0 ? input.reason.trim() : null;

  return Object.freeze({
    consent: Object.freeze({
      ...consent,
      consentStatus: 'withdrawn',
      withdrawnAt: withdrawn.iso,
      withdrawalReason,
    }),
    blocksActivation: true,
    requiresSessionRevocation: true,
  });
}

/**
 * Evaluates whether a student account has sufficient, unwithdrawn consent for the
 * configured legal assurance requirement (e.g. provisional dev gate vs statutory DPDP launch).
 */
export function evaluateConsentActivationEligibility(
  input: EvaluateConsentActivationInput
): ConsentActivationDecision {
  const { studentAccount, consentRecords, requiredAssuranceLevel } = input;

  if (studentAccount.accountType !== 'student') {
    return Object.freeze({
      eligible: false,
      reason: 'INVALID_ACCOUNT_TYPE',
      assuranceLevel: null,
      consentId: null,
    });
  }

  if (
    studentAccount.accountStatus === 'suspended' ||
    studentAccount.accountStatus === 'deactivated' ||
    studentAccount.accountStatus === 'erased'
  ) {
    const latest = [...consentRecords]
      .filter((r) => r.studentUserId === studentAccount.id)
      .sort(
        (a, b) =>
          parseTimestamp(b.grantedAt, 'consent.grantedAt').epochMs -
          parseTimestamp(a.grantedAt, 'consent.grantedAt').epochMs
      )[0];

    return Object.freeze({
      eligible: false,
      reason: 'ACCOUNT_INACTIVE',
      assuranceLevel: latest ? latest.legalAssuranceLevel : null,
      consentId: latest ? latest.id : null,
    });
  }

  const matching = [...consentRecords]
    .filter((record) => record.studentUserId === studentAccount.id)
    .sort(
      (a, b) =>
        parseTimestamp(b.grantedAt, 'consent.grantedAt').epochMs -
        parseTimestamp(a.grantedAt, 'consent.grantedAt').epochMs
    );

  const latest = matching[0];
  if (!latest) {
    return Object.freeze({
      eligible: false,
      reason: 'CONSENT_MISSING',
      assuranceLevel: null,
      consentId: null,
    });
  }

  if (latest.consentStatus === 'withdrawn') {
    return Object.freeze({
      eligible: false,
      reason: 'CONSENT_WITHDRAWN',
      assuranceLevel: latest.legalAssuranceLevel,
      consentId: latest.id,
    });
  }

  if (
    requiredAssuranceLevel === 'statutory_dpdp_verified' &&
    latest.legalAssuranceLevel !== 'statutory_dpdp_verified'
  ) {
    return Object.freeze({
      eligible: false,
      reason: 'STATUTORY_CONSENT_REQUIRED',
      assuranceLevel: latest.legalAssuranceLevel,
      consentId: latest.id,
    });
  }

  return Object.freeze({
    eligible: true,
    reason: 'ELIGIBLE',
    assuranceLevel: latest.legalAssuranceLevel,
    consentId: latest.id,
  });
}
