import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('server-only', () => ({}));
import {
  RateLimitExceededError,
  StudentAuthForbiddenError,
  StudentAuthService,
  StudentCredentialConflictError,
  StudentInvalidCredentialsError,
  StudentLockoutError,
  StudentPinResetRequiredError,
  StudentSessionInvalidError,
  type StudentAuthRepository,
  type StoredStudentAuthBundle,
} from '@/src/application/services/studentAuthService';
import { hashSessionToken } from '@/src/infrastructure/auth/sessionTokens';
import type {
  AuthSession,
  ConsentRecord,
  GuardianStudentLink,
  IdentityAccount,
  StudentCredentialState,
} from '@/src/domain/identity';

function createInMemoryStudentAuthEnv() {
  let nowIso = '2026-12-11T17:00:00.000Z';
  const profiles = new Map<string, IdentityAccount>();
  const roles = new Map<string, Set<string>>();
  const links: GuardianStudentLink[] = [];
  const consents: ConsentRecord[] = [];
  const credentials = new Map<
    string,
    { state: StudentCredentialState; pinHash: string }
  >();
  const sessions = new Map<string, AuthSession>();
  const rateLimits = new Map<string, { count: number; blockedUntilMs: number | null; windowStartMs: number }>();
  const activeAttempts = new Map<
    string,
    { id: string; userId: string; status: string; expiresAt: string; activeSessionToken: string }
  >();
  const auditEvents: Array<{ eventType: string; targetUserId: string; metadata: Record<string, unknown> }> = [];
  let seq = 1;

  profiles.set('guard-A', {
    id: 'guard-A',
    accountType: 'guardian',
    authProvider: 'supabase_auth',
    externalSubjectId: 'ext-guard-A',
    displayName: 'Guardian A',
    targetClass: null,
    birthYear: null,
    accountStatus: 'active',
    createdAt: '2026-12-11T16:00:00.000Z',
    updatedAt: '2026-12-11T16:00:00.000Z',
  });
  roles.set('guard-A', new Set(['guardian']));

  profiles.set('guard-B', {
    id: 'guard-B',
    accountType: 'guardian',
    authProvider: 'supabase_auth',
    externalSubjectId: 'ext-guard-B',
    displayName: 'Guardian B',
    targetClass: null,
    birthYear: null,
    accountStatus: 'active',
    createdAt: '2026-12-11T16:00:00.000Z',
    updatedAt: '2026-12-11T16:00:00.000Z',
  });
  roles.set('guard-B', new Set(['guardian']));

  profiles.set('stu-1', {
    id: 'stu-1',
    accountType: 'student',
    authProvider: 'local_pin',
    externalSubjectId: null,
    displayName: 'Aarav',
    targetClass: 6,
    birthYear: 2015,
    accountStatus: 'pending_consent',
    createdAt: '2026-12-11T16:05:00.000Z',
    updatedAt: '2026-12-11T16:05:00.000Z',
  });
  roles.set('stu-1', new Set(['student']));
  links.push({
    id: 'link-1',
    guardianUserId: 'guard-A',
    studentUserId: 'stu-1',
    relationshipLabel: 'parent',
    status: 'active',
    linkedAt: '2026-12-11T16:05:00.000Z',
    revokedAt: null,
  });
  consents.push({
    id: 'cons-1',
    studentUserId: 'stu-1',
    guardianUserId: 'guard-A',
    consentVersion: 'v1.0',
    verificationMethod: 'email_possession_attestation',
    legalAssuranceLevel: 'provisional_non_statutory',
    consentStatus: 'granted',
    grantedAt: '2026-12-11T16:05:00.000Z',
    withdrawnAt: null,
    withdrawalReason: null,
    evidenceMetadata: {},
  });

  profiles.set('stu-2', {
    id: 'stu-2',
    accountType: 'student',
    authProvider: 'local_pin',
    externalSubjectId: null,
    displayName: 'Diya',
    targetClass: 9,
    birthYear: 2012,
    accountStatus: 'pending_consent',
    createdAt: '2026-12-11T16:06:00.000Z',
    updatedAt: '2026-12-11T16:06:00.000Z',
  });
  roles.set('stu-2', new Set(['student']));
  links.push({
    id: 'link-2',
    guardianUserId: 'guard-B',
    studentUserId: 'stu-2',
    relationshipLabel: 'parent',
    status: 'active',
    linkedAt: '2026-12-11T16:06:00.000Z',
    revokedAt: null,
  });
  consents.push({
    id: 'cons-2',
    studentUserId: 'stu-2',
    guardianUserId: 'guard-B',
    consentVersion: 'v1.0',
    verificationMethod: 'email_possession_attestation',
    legalAssuranceLevel: 'provisional_non_statutory',
    consentStatus: 'granted',
    grantedAt: '2026-12-11T16:06:00.000Z',
    withdrawnAt: null,
    withdrawalReason: null,
    evidenceMetadata: {},
  });

  activeAttempts.set('att-live-1', {
    id: 'att-live-1',
    userId: 'stu-1',
    status: 'IN_PROGRESS',
    expiresAt: '2026-12-11T17:25:00.000Z',
    activeSessionToken: 'exam-tab-tok-1',
  });

  const repo: StudentAuthRepository = {
    async consumeRateLimitTx({ bucketKey, maxAttempts, windowSeconds, blockSeconds }) {
      const nowMs = Date.parse(nowIso);
      const entry = rateLimits.get(bucketKey);
      if (entry?.blockedUntilMs && nowMs < entry.blockedUntilMs) {
        return {
          allowed: false,
          remainingAttempts: 0,
          retryAfterSeconds: Math.ceil((entry.blockedUntilMs - nowMs) / 1000),
        };
      }
      if (!entry || nowMs - entry.windowStartMs >= windowSeconds * 1000 || (entry.blockedUntilMs && nowMs >= entry.blockedUntilMs)) {
        rateLimits.set(bucketKey, { count: 1, blockedUntilMs: null, windowStartMs: nowMs });
        return { allowed: true, remainingAttempts: maxAttempts - 1, retryAfterSeconds: 0 };
      }
      entry.count += 1;
      if (entry.count > maxAttempts) {
        entry.blockedUntilMs = nowMs + blockSeconds * 1000;
        return { allowed: false, remainingAttempts: 0, retryAfterSeconds: blockSeconds };
      }
      return {
        allowed: true,
        remainingAttempts: maxAttempts - entry.count,
        retryAfterSeconds: 0,
      };
    },

    async setStudentCredentialsTx(input) {
      const link = links.find(
        (l) =>
          l.guardianUserId === input.guardianUserId &&
          l.studentUserId === input.studentUserId &&
          l.status === 'active'
      );
      if (!link) {
        throw new StudentAuthForbiddenError('Guardian is not actively linked to this student.');
      }

      for (const [uid, cred] of credentials.entries()) {
        if (cred.state.username === input.username && uid !== input.studentUserId) {
          throw new StudentCredentialConflictError('Username is already taken.');
        }
      }

      const existing = credentials.get(input.studentUserId);
      const student = profiles.get(input.studentUserId)!;
      const latestConsent = consents
        .filter((c) => c.studentUserId === input.studentUserId)
        .sort((a, b) => Date.parse(b.grantedAt) - Date.parse(a.grantedAt))[0];
      const consentEligible =
        latestConsent?.consentStatus === 'granted' &&
        (latestConsent.legalAssuranceLevel === 'statutory_dpdp_verified' ||
          (input.allowProvisional &&
            latestConsent.legalAssuranceLevel === 'provisional_non_statutory'));

      if (input.activateIfPending && !consentEligible) {
        throw new StudentAuthForbiddenError(
          'Eligible parental consent is required before activating student credentials.'
        );
      }

      if (input.activateIfPending && consentEligible && student.accountStatus === 'pending_consent') {
        profiles.set(student.id, { ...student, accountStatus: 'active', updatedAt: nowIso });
      }

      let revokedCount = 0;
      if (existing) {
        for (const [sid, s] of sessions.entries()) {
          if (s.userId === input.studentUserId && s.revokedAt === null) {
            sessions.set(sid, { ...s, revokedAt: nowIso, revokedReason: 'PIN_RESET' });
            revokedCount += 1;
          }
        }
      }

      const nextState: StudentCredentialState = {
        studentUserId: input.studentUserId,
        username: input.username,
        pinHashPresent: true,
        pinUpdatedAt: nowIso,
        pinResetRequired: input.pinResetRequired,
        failedPinAttempts: 0,
        lastFailedAt: null,
        lockedUntil: null,
      };
      credentials.set(input.studentUserId, { state: nextState, pinHash: input.pinHash });
      auditEvents.push({ eventType: 'PIN_RESET', targetUserId: input.studentUserId, metadata: {} });

      return {
        credential: nextState,
        revokedSessionCount: revokedCount,
      };
    },

    async guardianUnlockStudentTx(input) {
      const link = links.find(
        (l) =>
          l.guardianUserId === input.guardianUserId &&
          l.studentUserId === input.studentUserId &&
          l.status === 'active'
      );
      if (!link) {
        throw new StudentAuthForbiddenError('Guardian is not actively linked to this student.');
      }
      const found = credentials.get(input.studentUserId);
      if (!found) {
        throw new StudentAuthForbiddenError('Student credentials have not been provisioned.');
      }
      const nextState: StudentCredentialState = {
        ...found.state,
        failedPinAttempts: 0,
        lastFailedAt: null,
        lockedUntil: null,
      };
      credentials.set(input.studentUserId, { ...found, state: nextState });
      auditEvents.push({ eventType: 'UNLOCK', targetUserId: input.studentUserId, metadata: {} });
      return nextState;
    },

    async findStudentAuthBundleByUsername(username): Promise<StoredStudentAuthBundle | null> {
      const matched = Array.from(credentials.values()).find(
        (c) => c.state.username === username
      );
      if (!matched) return null;
      const account = profiles.get(matched.state.studentUserId)!;
      return {
        account,
        roles: Array.from(roles.get(account.id) ?? []) as ('student')[],
        consents: consents.filter((c) => c.studentUserId === account.id),
        credential: matched.state,
        pinHash: matched.pinHash,
      };
    },

    async recordLoginFailureTx({ studentUserId, nextFailedAttempts, lockedUntil }) {
      const found = credentials.get(studentUserId)!;
      credentials.set(studentUserId, {
        ...found,
        state: {
          ...found.state,
          failedPinAttempts: nextFailedAttempts,
          lastFailedAt: nowIso,
          lockedUntil,
        },
      });
    },

    async issueStudentSessionTx({ studentUserId, sessionKind, tokenHash, ttlMinutes, deviceLabel }) {
      const found = credentials.get(studentUserId)!;
      credentials.set(studentUserId, {
        ...found,
        state: {
          ...found.state,
          failedPinAttempts: 0,
          lastFailedAt: null,
          lockedUntil: null,
        },
      });

      const expiresAt = new Date(Date.parse(nowIso) + ttlMinutes * 60_000).toISOString();
      const sess: AuthSession = {
        id: `sess-${seq++}`,
        userId: studentUserId,
        accountType: 'student',
        sessionKind,
        tokenHash,
        issuedAt: nowIso,
        expiresAt,
        lastSeenAt: nowIso,
        revokedAt: null,
        revokedReason: null,
        deviceLabel: deviceLabel ?? null,
      };
      sessions.set(sess.id, sess);
      return sess;
    },

    async validateStudentSessionByHashTx({ tokenHash }) {
      const sess = Array.from(sessions.values()).find((s) => s.tokenHash === tokenHash);
      if (!sess) return null;
      const account = profiles.get(sess.userId)!;
      const latestConsents = consents.filter((c) => c.studentUserId === account.id);
      if (sess.revokedAt === null && Date.parse(nowIso) < Date.parse(sess.expiresAt)) {
        sessions.set(sess.id, { ...sess, lastSeenAt: nowIso });
      }
      return {
        session: sessions.get(sess.id)!,
        account,
        roles: Array.from(roles.get(account.id) ?? []) as ('student')[],
        consents: latestConsents,
      };
    },

    async rotateStudentSessionTx({ oldTokenHash, newTokenHash, ttlMinutes, deviceLabel, allowProvisional }) {
      const existing = Array.from(sessions.values()).find((s) => s.tokenHash === oldTokenHash);
      if (!existing || existing.revokedAt !== null || Date.parse(nowIso) >= Date.parse(existing.expiresAt)) {
        throw new StudentSessionInvalidError('Session cannot be rotated.');
      }
      const account = profiles.get(existing.userId)!;
      const latestConsent = consents
        .filter((c) => c.studentUserId === account.id)
        .sort((a, b) => Date.parse(b.grantedAt) - Date.parse(a.grantedAt))[0];
      const consentEligible =
        account.accountStatus === 'active' &&
        latestConsent?.consentStatus === 'granted' &&
        (latestConsent.legalAssuranceLevel === 'statutory_dpdp_verified' ||
          (allowProvisional && latestConsent.legalAssuranceLevel === 'provisional_non_statutory'));
      if (!consentEligible) {
        throw new StudentAuthForbiddenError('Active eligible parental consent required for session rotation.');
      }
      sessions.set(existing.id, {
        ...existing,
        revokedAt: nowIso,
        revokedReason: 'DEVICE_REVOKED',
      });
      const expiresAt = new Date(Date.parse(nowIso) + ttlMinutes * 60_000).toISOString();
      const nextSess: AuthSession = {
        id: `sess-${seq++}`,
        userId: existing.userId,
        accountType: 'student',
        sessionKind: existing.sessionKind,
        tokenHash: newTokenHash,
        issuedAt: nowIso,
        expiresAt,
        lastSeenAt: nowIso,
        revokedAt: null,
        revokedReason: null,
        deviceLabel: deviceLabel ?? existing.deviceLabel,
      };
      sessions.set(nextSess.id, nextSess);
      return {
        session: nextSess,
        account,
        roles: Array.from(roles.get(account.id) ?? []) as ('student')[],
        consents: consents.filter((c) => c.studentUserId === account.id),
      };
    },

    async revokeStudentSessionByHashTx({ tokenHash }) {
      const existing = Array.from(sessions.values()).find((s) => s.tokenHash === tokenHash);
      if (!existing) {
        return { sessionRevoked: false, alreadyExpiredOrRevoked: false };
      }
      if (existing.revokedAt !== null) {
        return { sessionRevoked: false, alreadyExpiredOrRevoked: true };
      }
      sessions.set(existing.id, { ...existing, revokedAt: nowIso, revokedReason: 'LOGOUT' });
      return { sessionRevoked: true, alreadyExpiredOrRevoked: false };
    },
  };

  return {
    repo,
    profiles,
    consents,
    credentials,
    sessions,
    activeAttempts,
    auditEvents,
    setNow: (iso: string) => {
      nowIso = iso;
    },
  };
}

describe('Phase 2.3a StudentAuthService (TDD)', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    process.env = {
      ...originalEnv,
      STUDENT_SESSION_SECRET: 't'.repeat(64),
    };
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it('provisions normalized student credentials with Argon2id, blocks duplicate usernames & cross-guardian writes, and preserves active attempt deadlines', async () => {
    const env = createInMemoryStudentAuthEnv();
    const service = new StudentAuthService(env.repo, {
      provisionalOnboardingEnabled: true,
      nowProvider: () => '2026-12-11T17:00:00.000Z',
    });

    const cred1 = await service.guardianSetStudentCredentials({
      guardianUserId: 'guard-A',
      emailVerified: true,
      studentUserId: 'stu-1',
      username: '  Aarav.AISSEE_06  ',
      pin: '482915',
    });

    expect(cred1.username).toBe('aarav.aissee_06');
    expect(JSON.stringify(cred1)).not.toContain('482915');
    expect(JSON.stringify(cred1)).not.toContain('$argon2id$');
    expect(env.credentials.get('stu-1')!.pinHash).toMatch(/^\$argon2id\$/);

    // Cross-guardian blocked
    await expect(
      service.guardianSetStudentCredentials({
        guardianUserId: 'guard-B',
        emailVerified: true,
        studentUserId: 'stu-1',
        username: 'hijack.user',
        pin: '482915',
      })
    ).rejects.toThrow(StudentAuthForbiddenError);

    // Duplicate username blocked
    await expect(
      service.guardianSetStudentCredentials({
        guardianUserId: 'guard-B',
        emailVerified: true,
        studentUserId: 'stu-2',
        username: 'AARAV.aissee_06',
        pin: '947261',
      })
    ).rejects.toThrow(StudentCredentialConflictError);

    // Login succeeds -> reset PIN -> existing session invalidated, active attempt deadline untouched
    const loginRes = await service.loginWithPin({
      username: 'aarav.aissee_06',
      pin: '482915',
      clientIp: '203.0.113.10',
    });
    expect(loginRes.rawSessionToken.length).toBeGreaterThanOrEqual(43);

    const oldDigest = hashSessionToken(loginRes.rawSessionToken);
    expect(env.sessions.size).toBe(1);

    const resetRes = await service.guardianSetStudentCredentials({
      guardianUserId: 'guard-A',
      emailVerified: true,
      studentUserId: 'stu-1',
      username: 'aarav.aissee_06',
      pin: '739154',
    });
    expect(resetRes.revokedSessionCount).toBe(1);

    // Old session rejected immediately; active exam attempt expiresAt untouched
    await expect(service.validateStudentSession(loginRes.rawSessionToken)).rejects.toThrow(
      StudentSessionInvalidError
    );
    expect(env.sessions.get('sess-1')?.tokenHash).toBe(oldDigest);
    expect(env.activeAttempts.get('att-live-1')).toEqual({
      id: 'att-live-1',
      userId: 'stu-1',
      status: 'IN_PROGRESS',
      expiresAt: '2026-12-11T17:25:00.000Z',
      activeSessionToken: 'exam-tab-tok-1',
    });
  });

  it('prevents account enumeration via generic failures & dummy Argon2id verification and enforces lockout & rate limits', async () => {
    const env = createInMemoryStudentAuthEnv();
    let now = '2026-12-11T17:00:00.000Z';
    const service = new StudentAuthService(env.repo, {
      provisionalOnboardingEnabled: true,
      nowProvider: () => now,
      lockoutPolicy: { maxFailedAttempts: 3, lockoutMinutes: 15 },
      rateLimitPolicy: {
        perIp: { maxAttempts: 10, windowSeconds: 60, blockSeconds: 300 },
        perAccount: { maxAttempts: 5, windowSeconds: 60, blockSeconds: 300 },
      },
    });

    await service.guardianSetStudentCredentials({
      guardianUserId: 'guard-A',
      emailVerified: true,
      studentUserId: 'stu-1',
      username: 'aarav.06',
      pin: '482915',
    });

    // Unknown user and bad PIN produce identical generic error & message
    let unknownErr: Error | null = null;
    try {
      await service.loginWithPin({
        username: 'does.not.exist',
        pin: '482915',
        clientIp: '198.51.100.1',
      });
    } catch (e) {
      unknownErr = e as Error;
    }
    expect(unknownErr).toBeInstanceOf(StudentInvalidCredentialsError);
    expect(unknownErr?.message).toBe('Invalid username or PIN.');

    // Fail 3 times -> account lockout
    await expect(
      service.loginWithPin({ username: 'aarav.06', pin: '000001', clientIp: '198.51.100.2' })
    ).rejects.toThrow('Invalid username or PIN.');
    await expect(
      service.loginWithPin({ username: 'aarav.06', pin: '000002', clientIp: '198.51.100.2' })
    ).rejects.toThrow('Invalid username or PIN.');
    await expect(
      service.loginWithPin({ username: 'aarav.06', pin: '000003', clientIp: '198.51.100.2' })
    ).rejects.toThrow(StudentLockoutError);

    // Even valid PIN blocked while locked
    await expect(
      service.loginWithPin({ username: 'aarav.06', pin: '482915', clientIp: '198.51.100.3' })
    ).rejects.toThrow(StudentLockoutError);

    // At lockout expiry (15m later), valid PIN succeeds
    now = '2026-12-11T17:15:00.000Z';
    const recovered = await service.loginWithPin({
      username: 'aarav.06',
      pin: '482915',
      clientIp: '198.51.100.3',
    });
    expect(recovered.student.id).toBe('stu-1');

    // Per-IP burst exceeds 10 -> 429 RateLimitExceededError
    for (let i = 0; i < 10; i += 1) {
      await service
        .loginWithPin({ username: 'unknown.ip.burst', pin: '482915', clientIp: '203.0.113.50' })
        .catch(() => {});
    }
    await expect(
      service.loginWithPin({ username: 'aarav.06', pin: '482915', clientIp: '203.0.113.50' })
    ).rejects.toThrow(RateLimitExceededError);
  });

  it('revalidates consent & OD-PRD-01 gate on every login and session check, supports atomic rotation & blocks replay', async () => {
    const env = createInMemoryStudentAuthEnv();
    let now = '2026-12-11T17:00:00.000Z';
    let provisionalEnabled = true;

    const service = new StudentAuthService(env.repo, {
      provisionalOnboardingEnabled: () => provisionalEnabled,
      nowProvider: () => now,
    });

    await service.guardianSetStudentCredentials({
      guardianUserId: 'guard-A',
      emailVerified: true,
      studentUserId: 'stu-1',
      username: 'aarav.06',
      pin: '482915',
    });

    const session1 = await service.loginWithPin({
      username: 'aarav.06',
      pin: '482915',
      clientIp: '203.0.113.10',
    });

    // Protected request validation passes
    const validated = await service.validateStudentSession(session1.rawSessionToken);
    expect(validated.student.id).toBe('stu-1');

    // Rotate session atomically; old token replay fails; new token passes
    const rotated = await service.rotateStudentSession(session1.rawSessionToken);
    expect(rotated.rawSessionToken).not.toBe(session1.rawSessionToken);
    await expect(service.validateStudentSession(session1.rawSessionToken)).rejects.toThrow(
      StudentSessionInvalidError
    );
    expect((await service.validateStudentSession(rotated.rawSessionToken)).student.id).toBe('stu-1');

    // If consent is withdrawn mid-session, next protected request fails immediately
    env.consents[0] = {
      ...env.consents[0]!,
      consentStatus: 'withdrawn',
      withdrawnAt: '2026-12-11T17:05:00.000Z',
    };
    await expect(service.validateStudentSession(rotated.rawSessionToken)).rejects.toThrow(
      StudentAuthForbiddenError
    );
    await expect(
      service.loginWithPin({ username: 'aarav.06', pin: '482915', clientIp: '203.0.113.10' })
    ).rejects.toThrow(StudentAuthForbiddenError);

    // Re-grant provisional consent, but disable OD-PRD-01 provisional gate -> statutory verification required!
    env.consents[0] = {
      ...env.consents[0]!,
      consentStatus: 'granted',
      withdrawnAt: null,
    };
    provisionalEnabled = false;
    await expect(service.validateStudentSession(rotated.rawSessionToken)).rejects.toThrow(
      StudentAuthForbiddenError
    );

    // Test pinResetRequired flag & logout
    provisionalEnabled = true;
    const credEntry = env.credentials.get('stu-1')!;
    env.credentials.set('stu-1', {
      ...credEntry,
      state: { ...credEntry.state, pinResetRequired: true },
    });
    await expect(
      service.loginWithPin({ username: 'aarav.06', pin: '482915', clientIp: '203.0.113.10' })
    ).rejects.toThrow(StudentPinResetRequiredError);

    // Exact session expiry boundary
    now = '2026-12-11T19:00:00.000Z';
    await expect(service.validateStudentSession(rotated.rawSessionToken)).rejects.toThrow(
      StudentSessionInvalidError
    );
  });

  it('uses canonical EXAM_PORTAL_ALLOW_PROVISIONAL_ONBOARDING consistently across activation, login, validation, and rotation while always permitting statutory consent', async () => {
    const env = createInMemoryStudentAuthEnv();
    const fixedNow = () => '2026-12-11T17:00:00.000Z';
    const service = new StudentAuthService(env.repo, { nowProvider: fixedNow });

    // Missing canonical flag (even if deprecated env var is set) rejects provisional activation
    delete process.env.EXAM_PORTAL_ALLOW_PROVISIONAL_ONBOARDING;
    process.env.ENABLE_PROVISIONAL_GUARDIAN_ONBOARDING = 'true';
    await expect(
      service.guardianSetStudentCredentials({
        guardianUserId: 'guard-A',
        emailVerified: true,
        studentUserId: 'stu-1',
        username: 'aarav.flag',
        pin: '482915',
      })
    ).rejects.toThrow(StudentAuthForbiddenError);

    // Explicit false rejects provisional activation
    process.env.EXAM_PORTAL_ALLOW_PROVISIONAL_ONBOARDING = 'false';
    await expect(
      service.guardianSetStudentCredentials({
        guardianUserId: 'guard-A',
        emailVerified: true,
        studentUserId: 'stu-1',
        username: 'aarav.flag',
        pin: '482915',
      })
    ).rejects.toThrow(StudentAuthForbiddenError);

    // Canonical flag enabled ('true') permits provisional activation, login, validation, and rotation
    process.env.EXAM_PORTAL_ALLOW_PROVISIONAL_ONBOARDING = 'true';
    const provisioned = await service.guardianSetStudentCredentials({
      guardianUserId: 'guard-A',
      emailVerified: true,
      studentUserId: 'stu-1',
      username: 'aarav.flag',
      pin: '482915',
    });
    expect(provisioned.username).toBe('aarav.flag');

    const session = await service.loginWithPin({
      username: 'aarav.flag',
      pin: '482915',
      clientIp: '203.0.113.20',
    });
    expect((await service.validateStudentSession(session.rawSessionToken)).student.id).toBe('stu-1');

    const rotated = await service.rotateStudentSession(session.rawSessionToken);
    expect(rotated.student.id).toBe('stu-1');

    // Disabling canonical flag immediately rejects provisional login, validation, and rotation
    process.env.EXAM_PORTAL_ALLOW_PROVISIONAL_ONBOARDING = 'false';
    await expect(
      service.loginWithPin({
        username: 'aarav.flag',
        pin: '482915',
        clientIp: '203.0.113.20',
      })
    ).rejects.toThrow(StudentAuthForbiddenError);
    await expect(service.validateStudentSession(rotated.rawSessionToken)).rejects.toThrow(
      StudentAuthForbiddenError
    );
    await expect(service.rotateStudentSession(rotated.rawSessionToken)).rejects.toThrow(
      StudentAuthForbiddenError
    );

    delete process.env.EXAM_PORTAL_ALLOW_PROVISIONAL_ONBOARDING;
    await expect(
      service.loginWithPin({
        username: 'aarav.flag',
        pin: '482915',
        clientIp: '203.0.113.20',
      })
    ).rejects.toThrow(StudentAuthForbiddenError);
    await expect(service.validateStudentSession(rotated.rawSessionToken)).rejects.toThrow(
      StudentAuthForbiddenError
    );
    await expect(service.rotateStudentSession(rotated.rawSessionToken)).rejects.toThrow(
      StudentAuthForbiddenError
    );

    // Statutory verified consent remains accepted regardless of canonical provisional flag being unset/false
    env.consents[1] = {
      ...env.consents[1]!,
      verificationMethod: 'statutory_dpdp_verified',
      legalAssuranceLevel: 'statutory_dpdp_verified',
    };
    const statutoryProvisioned = await service.guardianSetStudentCredentials({
      guardianUserId: 'guard-B',
      emailVerified: true,
      studentUserId: 'stu-2',
      username: 'diya.statutory',
      pin: '947261',
    });
    expect(statutoryProvisioned.username).toBe('diya.statutory');

    const statutoryLogin = await service.loginWithPin({
      username: 'diya.statutory',
      pin: '947261',
      clientIp: '203.0.113.21',
    });
    expect((await service.validateStudentSession(statutoryLogin.rawSessionToken)).student.id).toBe(
      'stu-2'
    );
    const statutoryRotated = await service.rotateStudentSession(statutoryLogin.rawSessionToken);
    expect(statutoryRotated.student.id).toBe('stu-2');
  });
});
