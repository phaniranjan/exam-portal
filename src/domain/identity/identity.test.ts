import { describe, expect, it } from 'vitest';
import {
  evaluateConsentActivationEligibility,
  grantParentalConsent,
  withdrawParentalConsent,
} from './consent';
import {
  completePinReset,
  evaluateCredentialLoginEligibility,
  markPinResetRequired,
  normalizeUsername,
  recordFailedPinAttempt,
  recordSuccessfulPinLogin,
  validatePinPolicy,
  validateUsername,
} from './credentials';
import {
  AuthSessionError,
  ConsentDomainError,
  CredentialPolicyError,
  InvalidIdentityInputError,
  InvalidRelationshipError,
} from './errors';
import {
  createAccountRecoveryEvent,
  sanitizeAuditMetadata,
} from './metadata';
import {
  createGuardianStudentLink,
  getActiveLinkedStudentIds,
  transitionGuardianStudentLinkStatus,
} from './relationships';
import {
  createAuthSession,
  isAuthSessionExpired,
  revokeAuthSession,
  touchAuthSession,
  validateAuthSession,
} from './sessions';
import type {
  AuthSession,
  IdentityAccount,
  StudentCredentialState,
} from './types';

function makeAccount(
  overrides: Partial<IdentityAccount> & { id: string; accountType: IdentityAccount['accountType'] }
): IdentityAccount {
  return {
    authProvider: overrides.accountType === 'guardian' ? 'supabase_auth' : 'local_pin',
    externalSubjectId: overrides.accountType === 'guardian' ? `sub-${overrides.id}` : null,
    displayName: `User ${overrides.id}`,
    targetClass: overrides.accountType === 'student' ? 6 : null,
    birthYear: overrides.accountType === 'student' ? 2015 : null,
    accountStatus: 'active',
    createdAt: '2026-12-11T10:00:00.000Z',
    updatedAt: '2026-12-11T10:00:00.000Z',
    ...overrides,
  };
}

function makeCredential(overrides: Partial<StudentCredentialState> = {}): StudentCredentialState {
  return {
    studentUserId: 'stu-1',
    username: 'aarav.aissee',
    pinHashPresent: true,
    pinUpdatedAt: '2026-12-11T10:00:00.000Z',
    pinResetRequired: false,
    failedPinAttempts: 0,
    lastFailedAt: null,
    lockedUntil: null,
    ...overrides,
  };
}

function makeSession(overrides: Partial<AuthSession> = {}): AuthSession {
  return {
    id: 'sess-1',
    userId: 'stu-1',
    accountType: 'student',
    sessionKind: 'student_web',
    tokenHash: 'a'.repeat(64),
    issuedAt: '2026-12-11T10:00:00.000Z',
    expiresAt: '2026-12-11T12:00:00.000Z',
    lastSeenAt: '2026-12-11T10:00:00.000Z',
    revokedAt: null,
    revokedReason: null,
    deviceLabel: 'Web Browser',
    ...overrides,
  };
}

describe('Phase 2.1 Pure Identity Domain', () => {
  describe('Guardian/student relationships', () => {
    const guardian = makeAccount({ id: 'guard-1', accountType: 'guardian' });
    const student1 = makeAccount({ id: 'stu-1', accountType: 'student' });
    const student2 = makeAccount({ id: 'stu-2', accountType: 'student' });

    it('creates valid guardian-to-student links and supports multiple children per guardian', () => {
      const link1 = createGuardianStudentLink({
        id: 'link-1',
        guardianAccount: guardian,
        studentAccount: student1,
        relationshipLabel: 'parent',
        linkedAt: '2026-12-11T10:05:00.000Z',
      });

      const link2 = createGuardianStudentLink({
        id: 'link-2',
        guardianAccount: guardian,
        studentAccount: student2,
        relationshipLabel: 'legal_guardian',
        linkedAt: '2026-12-11T10:06:00.000Z',
        existingLinks: [link1],
      });

      expect(link1.status).toBe('active');
      expect(link1.revokedAt).toBeNull();
      expect(getActiveLinkedStudentIds(guardian.id, [link1, link2])).toEqual(['stu-1', 'stu-2']);
    });

    it('rejects self-linking and student-to-student or non-guardian links', () => {
      expect(() =>
        createGuardianStudentLink({
          id: 'link-self',
          guardianAccount: guardian,
          studentAccount: { ...guardian, accountType: 'student' },
          relationshipLabel: 'parent',
          linkedAt: '2026-12-11T10:05:00.000Z',
        })
      ).toThrow(InvalidRelationshipError);

      expect(() =>
        createGuardianStudentLink({
          id: 'link-stu-stu',
          guardianAccount: student1,
          studentAccount: student2,
          relationshipLabel: 'parent',
          linkedAt: '2026-12-11T10:05:00.000Z',
        })
      ).toThrow(InvalidRelationshipError);

      expect(() =>
        createGuardianStudentLink({
          id: 'link-guard-guard',
          guardianAccount: guardian,
          studentAccount: makeAccount({ id: 'guard-2', accountType: 'guardian' }),
          relationshipLabel: 'parent',
          linkedAt: '2026-12-11T10:05:00.000Z',
        })
      ).toThrow(InvalidRelationshipError);
    });

    it('rejects duplicate active relationships for the same guardian and student', () => {
      const active = createGuardianStudentLink({
        id: 'link-1',
        guardianAccount: guardian,
        studentAccount: student1,
        relationshipLabel: 'parent',
        linkedAt: '2026-12-11T10:05:00.000Z',
      });

      expect(() =>
        createGuardianStudentLink({
          id: 'link-dup',
          guardianAccount: guardian,
          studentAccount: student1,
          relationshipLabel: 'parent',
          linkedAt: '2026-12-11T10:06:00.000Z',
          existingLinks: [active],
        })
      ).toThrowError(expect.objectContaining({ code: 'DUPLICATE_ACTIVE_RELATIONSHIP' }));
    });

    it('transitions active link to unlinked or revoked immutably and rejects repeated/invalid transitions', () => {
      const active = createGuardianStudentLink({
        id: 'link-1',
        guardianAccount: guardian,
        studentAccount: student1,
        relationshipLabel: 'parent',
        linkedAt: '2026-12-11T10:05:00.000Z',
      });

      expect(() =>
        transitionGuardianStudentLinkStatus({
          link: active,
          nextStatus: 'revoked',
          occurredAt: '2026-12-11T10:04:59.000Z',
        })
      ).toThrow(InvalidIdentityInputError);

      const revoked = transitionGuardianStudentLinkStatus({
        link: active,
        nextStatus: 'revoked',
        occurredAt: '2026-12-11T10:05:00.000Z',
      });

      expect(active.status).toBe('active');
      expect(revoked.status).toBe('revoked');
      expect(revoked.revokedAt).toBe('2026-12-11T10:05:00.000Z');
      expect(getActiveLinkedStudentIds(guardian.id, [revoked])).toEqual([]);

      expect(() =>
        transitionGuardianStudentLinkStatus({
          link: revoked,
          nextStatus: 'unlinked',
          occurredAt: '2026-12-11T10:10:00.000Z',
        })
      ).toThrow(InvalidRelationshipError);
    });
  });

  describe('Consent lifecycle and statutory assurance distinction', () => {
    const guardian = makeAccount({ id: 'guard-1', accountType: 'guardian' });
    const student = makeAccount({
      id: 'stu-1',
      accountType: 'student',
      accountStatus: 'pending_consent',
    });

    it('creates valid provisional email-possession consent and distinguishes it from statutory DPDP verification', () => {
      const provisional = grantParentalConsent({
        id: 'cons-1',
        guardianAccount: guardian,
        studentAccount: student,
        consentVersion: 'v1.0-dpdp-provisional',
        verificationMethod: 'email_possession_attestation',
        grantedAt: '2026-12-11T10:10:00.000Z',
        evidenceMetadata: { channel: 'guardian_email_attestation' },
      });

      expect(provisional.legalAssuranceLevel).toBe('provisional_non_statutory');
      expect(provisional.consentStatus).toBe('granted');

      const provisionalAllowed = evaluateConsentActivationEligibility({
        studentAccount: student,
        consentRecords: [provisional],
        requiredAssuranceLevel: 'provisional_non_statutory',
      });
      expect(provisionalAllowed).toEqual({
        eligible: true,
        reason: 'ELIGIBLE',
        assuranceLevel: 'provisional_non_statutory',
        consentId: 'cons-1',
      });

      const statutoryRequired = evaluateConsentActivationEligibility({
        studentAccount: student,
        consentRecords: [provisional],
        requiredAssuranceLevel: 'statutory_dpdp_verified',
      });
      expect(statutoryRequired).toEqual({
        eligible: false,
        reason: 'STATUTORY_CONSENT_REQUIRED',
        assuranceLevel: 'provisional_non_statutory',
        consentId: 'cons-1',
      });
    });

    it('rejects claiming statutory_dpdp_verified assurance from email_possession_attestation or pending methods', () => {
      expect(() =>
        grantParentalConsent({
          id: 'cons-bad',
          guardianAccount: guardian,
          studentAccount: student,
          consentVersion: 'v1.0',
          verificationMethod: 'email_possession_attestation',
          legalAssuranceLevel: 'statutory_dpdp_verified',
          grantedAt: '2026-12-11T10:10:00.000Z',
        })
      ).toThrowError(expect.objectContaining({ code: 'INSUFFICIENT_CONSENT_ASSURANCE' }));

      expect(() =>
        grantParentalConsent({
          id: 'cons-bad-pending',
          guardianAccount: guardian,
          studentAccount: student,
          consentVersion: 'v1.0',
          verificationMethod: 'statutory_dpdp_pending',
          legalAssuranceLevel: 'statutory_dpdp_verified',
          grantedAt: '2026-12-11T10:10:00.000Z',
        })
      ).toThrowError(expect.objectContaining({ code: 'INSUFFICIENT_CONSENT_ASSURANCE' }));
    });

    it('rejects claiming provisional_non_statutory assurance for statutory_dpdp_verified method and accepts valid statutory consent', () => {
      expect(() =>
        grantParentalConsent({
          id: 'cons-mismatch',
          guardianAccount: guardian,
          studentAccount: student,
          consentVersion: 'v2.0',
          verificationMethod: 'statutory_dpdp_verified',
          legalAssuranceLevel: 'provisional_non_statutory',
          grantedAt: '2026-12-11T10:10:00.000Z',
        })
      ).toThrow(ConsentDomainError);

      const statutory = grantParentalConsent({
        id: 'cons-stat',
        guardianAccount: guardian,
        studentAccount: student,
        consentVersion: 'v2.0-dpdp-verified',
        verificationMethod: 'statutory_dpdp_verified',
        grantedAt: '2026-12-11T10:15:00.000Z',
      });

      expect(statutory.legalAssuranceLevel).toBe('statutory_dpdp_verified');
      expect(
        evaluateConsentActivationEligibility({
          studentAccount: student,
          consentRecords: [statutory],
          requiredAssuranceLevel: 'statutory_dpdp_verified',
        })
      ).toEqual({
        eligible: true,
        reason: 'ELIGIBLE',
        assuranceLevel: 'statutory_dpdp_verified',
        consentId: 'cons-stat',
      });
    });

    it('blocks activation when consent is missing, withdrawn, or account is deactivated/erased', () => {
      expect(
        evaluateConsentActivationEligibility({
          studentAccount: student,
          consentRecords: [],
          requiredAssuranceLevel: 'provisional_non_statutory',
        })
      ).toEqual({
        eligible: false,
        reason: 'CONSENT_MISSING',
        assuranceLevel: null,
        consentId: null,
      });

      const granted = grantParentalConsent({
        id: 'cons-1',
        guardianAccount: guardian,
        studentAccount: student,
        consentVersion: 'v1.0',
        verificationMethod: 'email_possession_attestation',
        grantedAt: '2026-12-11T10:10:00.000Z',
      });

      const withdrawnResult = withdrawParentalConsent({
        consent: granted,
        actorGuardianUserId: guardian.id,
        withdrawnAt: '2026-12-11T10:10:00.000Z',
        reason: 'Parent requested pause',
      });

      expect(withdrawnResult.blocksActivation).toBe(true);
      expect(withdrawnResult.requiresSessionRevocation).toBe(true);
      expect(withdrawnResult.consent.consentStatus).toBe('withdrawn');

      expect(
        evaluateConsentActivationEligibility({
          studentAccount: student,
          consentRecords: [withdrawnResult.consent],
          requiredAssuranceLevel: 'provisional_non_statutory',
        })
      ).toEqual({
        eligible: false,
        reason: 'CONSENT_WITHDRAWN',
        assuranceLevel: 'provisional_non_statutory',
        consentId: 'cons-1',
      });

      expect(
        evaluateConsentActivationEligibility({
          studentAccount: { ...student, accountStatus: 'deactivated' },
          consentRecords: [granted],
          requiredAssuranceLevel: 'provisional_non_statutory',
        })
      ).toEqual({
        eligible: false,
        reason: 'ACCOUNT_INACTIVE',
        assuranceLevel: 'provisional_non_statutory',
        consentId: 'cons-1',
      });

      expect(() =>
        withdrawParentalConsent({
          consent: withdrawnResult.consent,
          actorGuardianUserId: guardian.id,
          withdrawnAt: '2026-12-11T10:15:00.000Z',
        })
      ).toThrow(ConsentDomainError);
    });

    it('rejects secret keys inside consent and recovery-event metadata across casing, nesting, and arrays without leaking values', () => {
      const secretKeys = [
        'PIN',
        'rawPin',
        'raw_pin',
        'pinHash',
        'pin_hash',
        'Password',
        'password_material',
        'otpCode',
        'OTP_CODE',
        'rawSessionToken',
        'session_token',
        'accessToken',
        'access_token',
        'refreshToken',
        'refresh_token',
        'credentialHash',
        'credential_hashes',
      ];

      for (const key of secretKeys) {
        const secretVal = `SECRET_VAL_${key}_999`;

        // Top-level consent evidence
        expect(() =>
          grantParentalConsent({
            id: 'cons-sec-top',
            guardianAccount: guardian,
            studentAccount: student,
            consentVersion: 'v1.0',
            verificationMethod: 'email_possession_attestation',
            grantedAt: '2026-12-11T10:10:00.000Z',
            evidenceMetadata: { [key]: secretVal },
          })
        ).toThrow(InvalidIdentityInputError);

        // Nested object in consent evidence + ensure rejected value never appears in error message
        try {
          grantParentalConsent({
            id: 'cons-sec-nested',
            guardianAccount: guardian,
            studentAccount: student,
            consentVersion: 'v1.0',
            verificationMethod: 'email_possession_attestation',
            grantedAt: '2026-12-11T10:10:00.000Z',
            evidenceMetadata: { context: { details: { [key]: secretVal } } },
          });
          expect.unreachable(`Expected nested consent rejection for key ${key}`);
        } catch (err) {
          expect(err).toBeInstanceOf(InvalidIdentityInputError);
          expect((err as Error).message).not.toContain(secretVal);
        }

        // Array containing nested object in recovery-event metadata
        try {
          createAccountRecoveryEvent({
            id: 'rec-sec-arr',
            targetUserId: student.id,
            actorUserId: guardian.id,
            eventType: 'PIN_RESET',
            verificationContext: 'guardian_email_reauth',
            createdAt: '2026-12-11T10:20:00.000Z',
            metadata: {
              steps: [{ step: 1 }, { payload: [{ [key]: secretVal }] }],
            },
          });
          expect.unreachable(`Expected array-nested recovery metadata rejection for key ${key}`);
        } catch (err) {
          expect(err).toBeInstanceOf(InvalidIdentityInputError);
          expect((err as Error).message).not.toContain(secretVal);
        }
      }

      // Legitimate non-secret audit metadata (including 'opinion' and nested arrays) passes
      const safe = sanitizeAuditMetadata({
        channel: 'guardian_portal',
        opinion: 'verified_parent_request',
        auditTrail: [{ step: 'reauth_ok', sessionId: 'sess-public-id-123' }],
      });
      expect(safe).toEqual({
        channel: 'guardian_portal',
        opinion: 'verified_parent_request',
        auditTrail: [{ step: 'reauth_ok', sessionId: 'sess-public-id-123' }],
      });
    });
  });

  describe('Student credentials and PIN policy', () => {
    it('normalizes valid usernames and rejects invalid or reserved usernames', () => {
      expect(normalizeUsername('  Aarav.AISSEE_06  ')).toBe('aarav.aissee_06');
      expect(validateUsername('aarav-2026')).toBe('aarav-2026');

      for (const bad of ['ab', 'a'.repeat(33), '.leadingdot', 'trailing-', 'has space', 'bad..dot', 'admin']) {
        expect(() => validateUsername(bad)).toThrow(CredentialPolicyError);
      }
    });

    it('validates PIN policy without leaking plaintext PINs in results or error messages', () => {
      const ok = validatePinPolicy('482915');
      expect(ok).toEqual({ valid: true, length: 6 });
      expect(JSON.stringify(ok)).not.toContain('482915');

      const invalidPins = ['12345', '123456', '654321', '111111', '000000', '12a456'];
      for (const pin of invalidPins) {
        try {
          validatePinPolicy(pin);
          expect.unreachable(`Expected PIN policy rejection for sample length ${pin.length}`);
        } catch (err) {
          expect(err).toBeInstanceOf(CredentialPolicyError);
          expect((err as Error).message).not.toContain(pin);
        }
      }
    });

    it('models failed attempt progression, lockout activation, exact expiry boundary, and reset-required flow', () => {
      const base = makeCredential();
      const policy = { maxFailedAttempts: 3, lockoutMinutes: 15 };

      const fail1 = recordFailedPinAttempt(base, '2026-12-11T10:00:00.000Z', policy);
      expect(fail1.isLocked).toBe(false);
      expect(fail1.remainingAttempts).toBe(2);
      expect(fail1.credential.failedPinAttempts).toBe(1);

      const fail2 = recordFailedPinAttempt(fail1.credential, '2026-12-11T10:01:00.000Z', policy);
      expect(fail2.isLocked).toBe(false);
      expect(fail2.remainingAttempts).toBe(1);

      const fail3 = recordFailedPinAttempt(fail2.credential, '2026-12-11T10:02:00.000Z', policy);
      expect(fail3.isLocked).toBe(true);
      expect(fail3.remainingAttempts).toBe(0);
      expect(fail3.lockedUntil).toBe('2026-12-11T10:17:00.000Z');

      // Just before expiry -> locked; exact expiry boundary -> eligible
      expect(
        evaluateCredentialLoginEligibility(fail3.credential, '2026-12-11T10:16:59.999Z')
      ).toEqual({
        allowed: false,
        reason: 'ACCOUNT_LOCKED',
        lockedUntil: '2026-12-11T10:17:00.000Z',
      });

      expect(
        evaluateCredentialLoginEligibility(fail3.credential, '2026-12-11T10:17:00.000Z')
      ).toEqual({
        allowed: true,
        reason: 'ALLOWED',
        lockedUntil: null,
      });

      const resetRequired = markPinResetRequired(fail3.credential);
      expect(
        evaluateCredentialLoginEligibility(resetRequired, '2026-12-11T11:00:00.000Z')
      ).toEqual({
        allowed: false,
        reason: 'PIN_RESET_REQUIRED',
        lockedUntil: null,
      });

      const resetDone = completePinReset(resetRequired, '2026-12-11T11:05:00.000Z');
      expect(resetDone.pinResetRequired).toBe(false);
      expect(resetDone.failedPinAttempts).toBe(0);
      expect(resetDone.lockedUntil).toBeNull();
      expect(resetDone.pinUpdatedAt).toBe('2026-12-11T11:05:00.000Z');

      const afterSuccess = recordSuccessfulPinLogin(fail2.credential);
      expect(afterSuccess.failedPinAttempts).toBe(0);
      expect(afterSuccess.lockedUntil).toBeNull();
    });
  });

  describe('Authentication sessions (separated from attempt lifecycle)', () => {
    const guardian = makeAccount({ id: 'guard-1', accountType: 'guardian' });
    const student = makeAccount({ id: 'stu-1', accountType: 'student' });

    it('creates valid guardian and student sessions independently and enforces type isolation', () => {
      const studentSess = createAuthSession({
        id: 'sess-s1',
        account: student,
        sessionKind: 'student_web',
        tokenHash: 'a'.repeat(64),
        issuedAt: '2026-12-11T10:00:00.000Z',
        ttlMinutes: 120,
      });

      const guardianSess = createAuthSession({
        id: 'sess-g1',
        account: guardian,
        sessionKind: 'guardian_web',
        tokenHash: 'b'.repeat(64),
        issuedAt: '2026-12-11T10:00:00.000Z',
        ttlMinutes: 60,
      });

      expect(studentSess.expiresAt).toBe('2026-12-11T12:00:00.000Z');
      expect(() =>
        createAuthSession({
          id: 'sess-mismatch',
          account: guardian,
          sessionKind: 'student_web',
          tokenHash: 'c'.repeat(64),
          issuedAt: '2026-12-11T10:00:00.000Z',
          ttlMinutes: 60,
        })
      ).toThrowError(expect.objectContaining({ code: 'SESSION_TYPE_MISMATCH' }));

      expect(() =>
        validateAuthSession({
          session: guardianSess,
          now: '2026-12-11T10:15:00.000Z',
          expectedSessionKinds: ['student_web', 'student_mobile_future'],
          expectedAccountTypes: ['student'],
        })
      ).toThrowError(expect.objectContaining({ code: 'SESSION_TYPE_MISMATCH' }));
    });

    it('rejects sessions at and after exact expiry timestamp (now >= expiresAt)', () => {
      const session = makeSession();
      expect(isAuthSessionExpired(session, '2026-12-11T11:59:59.999Z')).toBe(false);
      expect(isAuthSessionExpired(session, '2026-12-11T12:00:00.000Z')).toBe(true);

      expect(
        validateAuthSession({
          session,
          now: '2026-12-11T11:59:59.999Z',
          expectedSessionKinds: ['student_web'],
        })
      ).toEqual(session);

      expect(() =>
        validateAuthSession({
          session,
          now: '2026-12-11T12:00:00.000Z',
          expectedSessionKinds: ['student_web'],
        })
      ).toThrow(AuthSessionError);
    });

    it('revokes sessions immutably, rejects revoked sessions, and rejects repeated revocation or invalid timestamps', () => {
      const session = makeSession();
      const touched = touchAuthSession(session, '2026-12-11T10:30:00.000Z');
      expect(touched.lastSeenAt).toBe('2026-12-11T10:30:00.000Z');
      expect(session.lastSeenAt).toBe('2026-12-11T10:00:00.000Z');

      const revoked = revokeAuthSession({
        session: touched,
        revokedAt: '2026-12-11T10:45:00.000Z',
        reason: 'PIN_RESET',
      });
      expect(revoked.revokedReason).toBe('PIN_RESET');

      expect(() =>
        validateAuthSession({
          session: revoked,
          now: '2026-12-11T10:50:00.000Z',
        })
      ).toThrowError(expect.objectContaining({ code: 'SESSION_REVOKED' }));

      expect(() =>
        revokeAuthSession({
          session: revoked,
          revokedAt: '2026-12-11T10:55:00.000Z',
          reason: 'LOGOUT',
        })
      ).toThrowError(expect.objectContaining({ code: 'INVALID_SESSION_TRANSITION' }));

      expect(() =>
        touchAuthSession(session, '2026-12-11T09:59:00.000Z')
      ).toThrow(InvalidIdentityInputError);

      // AuthSession contains no examination attempt lifecycle fields (e.g. activeSessionToken)
      expect('activeSessionToken' in session).toBe(false);
    });
  });
});
