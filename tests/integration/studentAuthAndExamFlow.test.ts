import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
vi.mock('server-only', () => ({}));

import {
  AttemptNotFoundError,
  AttemptSubmissionService,
  SyncVersionConflictError,
  type AttemptSubmissionRepository,
  type StoredAttemptRecord,
  type StoredPaperRecord,
  type StoredQuestionWithAnswerKey,
} from '@/src/application/services/attemptSubmissionService';
import {
  AttemptExpiredError,
  AttemptOwnershipError,
  SessionConflictError,
} from '@/src/domain/attempts';
import {
  StudentAuthForbiddenError,
  StudentAuthService,
  StudentCredentialConflictError,
  StudentSessionInvalidError,
  type StoredStudentAuthBundle,
  type StudentAuthRepository,
} from '@/src/application/services/studentAuthService';
import type { EvaluatedAttemptReview } from '@/src/application/dto/exam';
import type {
  AuthSession,
  ConsentRecord,
  GuardianStudentLink,
  IdentityAccount,
  StudentCredentialState,
} from '@/src/domain/identity';

function createIntegratedTestWorld() {
  let nowIso = '2026-12-11T17:00:00.000Z';
  let seq = 1;

  const profiles = new Map<string, IdentityAccount>();
  const roles = new Map<string, Set<string>>();
  const links: GuardianStudentLink[] = [];
  const consents: ConsentRecord[] = [];
  const credentials = new Map<string, { state: StudentCredentialState; pinHash: string }>();
  const sessions = new Map<string, AuthSession>();
  const rateLimits = new Map<
    string,
    { count: number; blockedUntilMs: number | null; windowStartMs: number }
  >();

  const attempts = new Map<string, StoredAttemptRecord>();
  const evaluations = new Map<string, EvaluatedAttemptReview>();

  const papers: StoredPaperRecord[] = [
    {
      id: 'b0000000-0000-0000-0000-000000000001',
      examId: 'a0000000-0000-0000-0000-000000000001',
      examSlug: 'aissee',
      title: 'AISSEE 2024 Model Paper',
      durationMinutes: 25,
      totalMarks: 3,
      isPublished: true,
    },
  ];
  const questions: StoredQuestionWithAnswerKey[] = [
    {
      id: 'd0000000-0000-0000-0000-000000000001',
      paperId: 'b0000000-0000-0000-0000-000000000001',
      section: 'Mathematics',
      questionNumber: 1,
      questionText: 'What is 1/2 + 1/4?',
      options: { A: '3/4', B: '2/6', C: '1/4', D: '1' },
      answerKeyId: 'ak-1',
      answerKeyRevision: 1,
      correctOption: 'A',
      marks: 3,
      negativeMarks: 0,
      explanation: '3/4 is the sum.',
    },
  ];

  profiles.set('guard-A', {
    id: 'guard-A',
    accountType: 'guardian',
    authProvider: 'supabase_auth',
    externalSubjectId: 'sub-guard-A',
    displayName: 'Guardian A',
    targetClass: null,
    birthYear: null,
    accountStatus: 'active',
    createdAt: nowIso,
    updatedAt: nowIso,
  });
  roles.set('guard-A', new Set(['guardian']));

  profiles.set('guard-B', {
    id: 'guard-B',
    accountType: 'guardian',
    authProvider: 'supabase_auth',
    externalSubjectId: 'sub-guard-B',
    displayName: 'Guardian B',
    targetClass: null,
    birthYear: null,
    accountStatus: 'active',
    createdAt: nowIso,
    updatedAt: nowIso,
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
    createdAt: nowIso,
    updatedAt: nowIso,
  });
  roles.set('stu-1', new Set(['student']));
  links.push({
    id: 'link-1',
    guardianUserId: 'guard-A',
    studentUserId: 'stu-1',
    relationshipLabel: 'parent',
    status: 'active',
    linkedAt: nowIso,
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
    grantedAt: nowIso,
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
    createdAt: nowIso,
    updatedAt: nowIso,
  });
  roles.set('stu-2', new Set(['student']));
  links.push({
    id: 'link-2',
    guardianUserId: 'guard-B',
    studentUserId: 'stu-2',
    relationshipLabel: 'parent',
    status: 'active',
    linkedAt: nowIso,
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
    grantedAt: nowIso,
    withdrawnAt: null,
    withdrawalReason: null,
    evidenceMetadata: {},
  });

  const studentAuthRepo: StudentAuthRepository = {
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
      if (
        !entry ||
        nowMs - entry.windowStartMs >= windowSeconds * 1000 ||
        (entry.blockedUntilMs && nowMs >= entry.blockedUntilMs)
      ) {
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
      for (const [uid, c] of credentials.entries()) {
        if (c.state.username === input.username && uid !== input.studentUserId) {
          throw new StudentCredentialConflictError('Username already taken.');
        }
      }
      const student = profiles.get(input.studentUserId)!;
      if (input.activateIfPending && student.accountStatus === 'pending_consent') {
        profiles.set(student.id, { ...student, accountStatus: 'active', updatedAt: nowIso });
      }
      const hadExisting = credentials.has(input.studentUserId);
      let revokedCount = 0;
      if (hadExisting) {
        for (const [sid, s] of sessions.entries()) {
          if (s.userId === input.studentUserId && s.revokedAt === null) {
            sessions.set(sid, { ...s, revokedAt: nowIso, revokedReason: 'PIN_RESET' });
            revokedCount += 1;
          }
        }
      }
      const state: StudentCredentialState = {
        studentUserId: input.studentUserId,
        username: input.username,
        pinHashPresent: true,
        pinUpdatedAt: nowIso,
        pinResetRequired: input.pinResetRequired,
        failedPinAttempts: 0,
        lastFailedAt: null,
        lockedUntil: null,
      };
      credentials.set(input.studentUserId, { state, pinHash: input.pinHash });
      return {
        credential: state,
        revokedSessionCount: revokedCount,
        accountStatus: profiles.get(input.studentUserId)!.accountStatus,
      };
    },

    async guardianUnlockStudentTx({ guardianUserId, studentUserId }) {
      const link = links.find(
        (l) =>
          l.guardianUserId === guardianUserId &&
          l.studentUserId === studentUserId &&
          l.status === 'active'
      );
      if (!link) {
        throw new StudentAuthForbiddenError('Guardian is not actively linked to this student.');
      }
      const found = credentials.get(studentUserId);
      if (!found) {
        throw new StudentAuthForbiddenError('Student credentials have not been provisioned.');
      }
      const next: StudentCredentialState = {
        ...found.state,
        failedPinAttempts: 0,
        lastFailedAt: null,
        lockedUntil: null,
      };
      credentials.set(studentUserId, { ...found, state: next });
      return next;
    },

    async findStudentAuthBundleByUsername(username): Promise<StoredStudentAuthBundle | null> {
      const matched = Array.from(credentials.values()).find((c) => c.state.username === username);
      if (!matched) return null;
      const account = profiles.get(matched.state.studentUserId)!;
      return {
        account,
        roles: Array.from(roles.get(account.id) ?? []) as 'student'[],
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
      return {
        failedPinAttempts: nextFailedAttempts,
        lockedUntil,
        isLocked: lockedUntil !== null,
      };
    },

    async issueStudentSessionTx({ studentUserId, sessionKind, tokenHash, ttlMinutes, deviceLabel }) {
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
      return {
        session: sess,
        account,
        roles: Array.from(roles.get(account.id) ?? []) as 'student'[],
        consents: consents.filter((c) => c.studentUserId === account.id),
      };
    },

    async rotateStudentSessionTx({ oldTokenHash, newTokenHash, ttlMinutes, deviceLabel }) {
      const existing = Array.from(sessions.values()).find((s) => s.tokenHash === oldTokenHash);
      if (
        !existing ||
        existing.revokedAt !== null ||
        Date.parse(nowIso) >= Date.parse(existing.expiresAt)
      ) {
        throw new StudentSessionInvalidError('Session cannot be rotated.');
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
      const account = profiles.get(existing.userId)!;
      return {
        session: nextSess,
        account,
        roles: Array.from(roles.get(account.id) ?? []) as 'student'[],
        consents: consents.filter((c) => c.studentUserId === account.id),
      };
    },

    async revokeStudentSessionByHashTx({ tokenHash }) {
      const existing = Array.from(sessions.values()).find((s) => s.tokenHash === tokenHash);
      if (!existing) return { sessionRevoked: false, alreadyExpiredOrRevoked: false };
      if (existing.revokedAt !== null) {
        return { sessionRevoked: false, alreadyExpiredOrRevoked: true };
      }
      sessions.set(existing.id, { ...existing, revokedAt: nowIso, revokedReason: 'LOGOUT' });
      return { sessionRevoked: true, alreadyExpiredOrRevoked: false };
    },
  };

  const attemptRepo: AttemptSubmissionRepository = {
    async findPublishedPaperByIdentifier(idOrSlug) {
      return papers.find((p) => p.id === idOrSlug || p.examSlug === idOrSlug) ?? null;
    },
    async findAttemptById(attemptId) {
      return attempts.get(attemptId) ?? null;
    },
    async findActiveAttemptForUserPaper(userId, paperId) {
      return (
        Array.from(attempts.values()).find(
          (a) => a.userId === userId && a.paperId === paperId && a.status === 'IN_PROGRESS'
        ) ?? null
      );
    },
    async findAttemptByUserIdempotencyKey(userId, idempotencyKey) {
      return (
        Array.from(attempts.values()).find(
          (a) => a.userId === userId && a.submitIdempotencyKey === idempotencyKey
        ) ?? null
      );
    },
    async startOrResumeAttemptTx(input) {
      const existing = Array.from(attempts.values()).find(
        (a) =>
          a.paperId === input.paperId &&
          a.userId === input.userId &&
          a.status === 'IN_PROGRESS'
      );
      if (existing) {
        return { attempt: existing, resumed: true };
      }
      const expiresAt = new Date(
        Date.parse(nowIso) + input.durationMinutes * 60_000
      ).toISOString();
      const created: StoredAttemptRecord = {
        id: input.attemptId || `att-${seq++}`,
        userId: input.userId,
        paperId: input.paperId,
        durationMinutes: input.durationMinutes,
        status: 'IN_PROGRESS',
        createdAt: nowIso,
        startedAt: nowIso,
        expiresAt,
        submittedAt: null,
        evaluatedAt: null,
        submissionReason: null,
        activeSessionToken: input.activeSessionToken,
        submitIdempotencyKey: null,
        submitRequestHash: null,
        responses: {},
        paletteStatus: {},
        lastSyncVersion: 0,
        score: 0,
        maxScore: papers[0]!.totalMarks,
        isSubmitted: false,
        completedAt: null,
      };
      attempts.set(created.id, created);
      return { attempt: created, resumed: false };
    },
    async syncAttemptResponsesTx(input) {
      const att = attempts.get(input.attemptId);
      if (!att) throw new AttemptNotFoundError('Attempt not found.');
      if (att.userId !== input.actorUserId) {
        throw new AttemptOwnershipError('Attempt does not belong to the authenticated student.');
      }
      if (att.activeSessionToken !== input.sessionToken) {
        throw new SessionConflictError('Active attempt session token mismatch.');
      }
      if (att.expiresAt && Date.parse(nowIso) >= Date.parse(att.expiresAt)) {
        throw new AttemptExpiredError('Attempt deadline has expired.');
      }
      if (att.lastSyncVersion !== input.expectedSyncVersion) {
        throw new SyncVersionConflictError('Sync version conflict.');
      }
      const nextVersion = att.lastSyncVersion + 1;
      const updated: StoredAttemptRecord = {
        ...att,
        responses: { ...input.responses },
        paletteStatus: { ...input.paletteStatus },
        lastSyncVersion: nextVersion,
      };
      attempts.set(att.id, updated);
      return {
        attemptId: att.id,
        lastSyncVersion: nextVersion,
        syncedAt: nowIso,
        expiresAt: att.expiresAt!,
      };
    },
    async listPaperQuestionsWithCurrentAnswerKeys(paperId) {
      return questions.filter((q) => q.paperId === paperId);
    },
    async getCurrentEvaluationReview(attemptId) {
      return evaluations.get(attemptId) ?? null;
    },
    async finalizeAttemptSubmissionAndEvaluationTx(input) {
      const att = attempts.get(input.attemptId)!;
      const updated: StoredAttemptRecord = {
        ...att,
        status: 'EVALUATED',
        submittedAt: nowIso,
        evaluatedAt: nowIso,
        submissionReason: input.submissionReason,
        submitIdempotencyKey: input.idempotencyKey,
        submitRequestHash: input.requestHash,
        responses: { ...input.responses },
        paletteStatus: { ...input.paletteStatus },
        score: input.result.totalScore,
        maxScore: input.result.maxScore,
        isSubmitted: true,
        completedAt: nowIso,
      };
      attempts.set(att.id, updated);
      const answerKey = questions.map((q) => {
        const selected = input.responses[q.id] ?? null;
        const isCorrect = selected === q.correctOption;
        return {
          questionId: q.id,
          questionNumber: q.questionNumber,
          section: q.section,
          questionText: q.questionText,
          userOption: selected,
          correctOption: q.correctOption,
          isCorrect,
          marks: isCorrect ? q.marks : 0,
          explanation: q.explanation,
        };
      });
      const review: EvaluatedAttemptReview = {
        attemptId: att.id,
        paperId: att.paperId,
        score: input.result.totalScore,
        maxScore: input.result.maxScore,
        percentage: input.result.percentage,
        correctCount: input.result.correctCount,
        incorrectCount: input.result.incorrectCount,
        unansweredCount: input.result.unansweredCount,
        timeTakenSeconds: 60,
        answerKey,
      };
      evaluations.set(att.id, review);
      return { outcome: 'EVALUATED', attempt: updated };
    },
  };

  const studentAuthService = new StudentAuthService(studentAuthRepo, {
    nowProvider: () => nowIso,
    lockoutPolicy: { maxFailedAttempts: 3, lockoutMinutes: 15 },
    rateLimitPolicy: {
      perIp: { maxAttempts: 15, windowSeconds: 60, blockSeconds: 300 },
      perAccount: { maxAttempts: 10, windowSeconds: 60, blockSeconds: 300 },
    },
  });
  const attemptService = new AttemptSubmissionService(attemptRepo, {
    now: () => new Date(nowIso),
  });

  return {
    profiles,
    consents,
    attempts,
    studentAuthService,
    attemptService,
    setNow: (iso: string) => {
      nowIso = iso;
    },
  };
}

let activeWorld = createIntegratedTestWorld();

const guardianTokens = new Map([
  ['guard-jwt-A', { userId: 'guard-A', email: 'ga@example.com', emailConfirmedAt: '2026-12-11T00:00:00Z' }],
  ['guard-jwt-B', { userId: 'guard-B', email: 'gb@example.com', emailConfirmedAt: '2026-12-11T00:00:00Z' }],
]);

vi.mock('@/lib/supabaseServer', () => ({
  isSupabaseServerConfigured: () => true,
  isServiceRoleConfigured: () => true,
  createUserScopedSupabaseClient: (token: string) => ({
    auth: {
      getUser: async () => {
        const g = guardianTokens.get(token);
        if (!g) return { data: { user: null }, error: new Error('Invalid JWT') };
        return {
          data: {
            user: {
              id: g.userId,
              email: g.email,
              email_confirmed_at: g.emailConfirmedAt,
              app_metadata: { provider: 'email' },
            },
          },
          error: null,
        };
      },
    },
  }),
  createPrivilegedServiceRoleClient: vi.fn(),
  createPublicServerSupabaseClient: vi.fn(),
  extractBearerToken: (h: string | null | undefined) =>
    h?.startsWith('Bearer ') ? h.slice(7).trim() || null : null,
}));

// Keep lib/studentAuthServer (authenticateStudentRequest, cookies, and CSRF origin checks) 100% REAL!
// Only point the repository factory used by studentAuthServer and attemptSubmissionRepository at activeWorld's stateful services.
vi.mock('@/src/infrastructure/supabase/studentAuthRepository', () => ({
  SupabaseStudentAuthRepository: vi.fn(),
  createStudentAuthService: () => activeWorld.studentAuthService,
}));

vi.mock('@/src/infrastructure/supabase/attemptSubmissionRepository', () => ({
  createSubmissionServiceForUser: () => activeWorld.attemptService,
}));

function extractCookieValueFromSetCookie(setCookie: string | null, name: string): string {
  const match = (setCookie ?? '').match(new RegExp(`${name}=([^;]+)`));
  if (!match?.[1]) throw new Error(`Expected cookie ${name} in Set-Cookie header`);
  return match[1];
}

describe('Phase 2.3b end-to-end HTTP route integration with real student cookies, CSRF & ownership', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    activeWorld = createIntegratedTestWorld();
    process.env = {
      ...originalEnv,
      NODE_ENV: 'test',
      STUDENT_SESSION_SECRET: 'q'.repeat(64),
      EXAM_PORTAL_ALLOW_PROVISIONAL_ONBOARDING: 'true',
    };
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it('runs guardian PIN setup -> student cookie login -> start/sync/submit -> cross-student & guardian-substitution rejection -> PIN reset/consent/logout revocation', async () => {
    const { PUT: putCredentials } = await import(
      '@/app/api/guardian/students/[studentId]/credentials/route'
    );
    const { POST: postUnlock } = await import(
      '@/app/api/guardian/students/[studentId]/unlock/route'
    );
    const { POST: studentLogin } = await import('@/app/api/auth/student/login/route');
    const { GET: studentSession } = await import('@/app/api/auth/student/session/route');
    const { POST: studentRotate } = await import('@/app/api/auth/student/rotate/route');
    const { POST: studentLogout } = await import('@/app/api/auth/student/logout/route');
    const { POST: startAttempt } = await import('@/app/api/attempts/route');
    const { PATCH: syncAttempt } = await import('@/app/api/attempts/[attemptId]/sync/route');
    const { POST: submitAttempt } = await import('@/app/api/attempts/[attemptId]/submit/route');

    // 1. Guardian B cannot set credentials for Guardian A's student; Guardian A succeeds
    const crossGuardRes = await putCredentials(
      new NextRequest('http://localhost/api/guardian/students/stu-1/credentials', {
        method: 'PUT',
        headers: { Origin: 'http://localhost', cookie: 'sb-access-token=guard-jwt-B' },
        body: JSON.stringify({ username: 'aarav.06', pin: '482915' }),
      }),
      { params: Promise.resolve({ studentId: 'stu-1' }) }
    );
    expect(crossGuardRes.status).toBe(403);

    const setStu1 = await putCredentials(
      new NextRequest('http://localhost/api/guardian/students/stu-1/credentials', {
        method: 'PUT',
        headers: { Origin: 'http://localhost', cookie: 'sb-access-token=guard-jwt-A' },
        body: JSON.stringify({ username: 'aarav.06', pin: '482915' }),
      }),
      { params: Promise.resolve({ studentId: 'stu-1' }) }
    );
    expect(setStu1.status).toBe(200);

    const setStu2 = await putCredentials(
      new NextRequest('http://localhost/api/guardian/students/stu-2/credentials', {
        method: 'PUT',
        headers: { Origin: 'http://localhost', cookie: 'sb-access-token=guard-jwt-B' },
        body: JSON.stringify({ username: 'diya.09', pin: '947261' }),
      }),
      { params: Promise.resolve({ studentId: 'stu-2' }) }
    );
    expect(setStu2.status).toBe(200);

    // 2. Unknown user and wrong PIN return generic 401; 3 failures lock -> guardian unlock restores
    const unknownLogin = await studentLogin(
      new NextRequest('http://localhost/api/auth/student/login', {
        method: 'POST',
        headers: { Origin: 'http://localhost' },
        body: JSON.stringify({ username: 'no.such.student', pin: '482915' }),
      })
    );
    expect(unknownLogin.status).toBe(401);
    expect(((await unknownLogin.json()) as { error: string }).error).toBe(
      'Invalid username or PIN.'
    );

    for (let i = 1; i <= 2; i += 1) {
      expect(
        (
          await studentLogin(
            new NextRequest('http://localhost/api/auth/student/login', {
              method: 'POST',
              headers: { Origin: 'http://localhost' },
              body: JSON.stringify({ username: 'aarav.06', pin: '000001' }),
            })
          )
        ).status
      ).toBe(401);
    }
    const lockRes = await studentLogin(
      new NextRequest('http://localhost/api/auth/student/login', {
        method: 'POST',
        headers: { Origin: 'http://localhost' },
        body: JSON.stringify({ username: 'aarav.06', pin: '000002' }),
      })
    );
    expect(lockRes.status).toBe(423);

    // Cross-guardian unlock denied; owning guardian unlocks
    expect(
      (
        await postUnlock(
          new NextRequest('http://localhost/api/guardian/students/stu-1/unlock', {
            method: 'POST',
            headers: { Origin: 'http://localhost', cookie: 'sb-access-token=guard-jwt-B' },
          }),
          { params: Promise.resolve({ studentId: 'stu-1' }) }
        )
      ).status
    ).toBe(403);
    expect(
      (
        await postUnlock(
          new NextRequest('http://localhost/api/guardian/students/stu-1/unlock', {
            method: 'POST',
            headers: { Origin: 'http://localhost', cookie: 'sb-access-token=guard-jwt-A' },
          }),
          { params: Promise.resolve({ studentId: 'stu-1' }) }
        )
      ).status
    ).toBe(200);

    // 3. Both students sign in via HTTP-only cookies
    const loginStu1 = await studentLogin(
      new NextRequest('http://localhost/api/auth/student/login', {
        method: 'POST',
        headers: { Origin: 'http://localhost' },
        body: JSON.stringify({ username: 'aarav.06', pin: '482915' }),
      })
    );
    expect(loginStu1.status).toBe(200);
    let cookieStu1 = extractCookieValueFromSetCookie(
      loginStu1.headers.get('set-cookie'),
      'ep-student-session'
    );

    const loginStu2 = await studentLogin(
      new NextRequest('http://localhost/api/auth/student/login', {
        method: 'POST',
        headers: { Origin: 'http://localhost' },
        body: JSON.stringify({ username: 'diya.09', pin: '947261' }),
      })
    );
    expect(loginStu2.status).toBe(200);
    const cookieStu2 = extractCookieValueFromSetCookie(
      loginStu2.headers.get('set-cookie'),
      'ep-student-session'
    );

    // 4. Guardian JWT cannot substitute for student session on /api/attempts* (and vice versa on guardian APIs)
    const guardOnExam = await startAttempt(
      new NextRequest('http://localhost/api/attempts', {
        method: 'POST',
        headers: {
          Origin: 'http://localhost',
          cookie: 'sb-access-token=guard-jwt-A',
          Authorization: 'Bearer guard-jwt-A',
        },
        body: JSON.stringify({ paperId: 'aissee' }),
      })
    );
    expect(guardOnExam.status).toBe(401);

    const stuOnGuard = await putCredentials(
      new NextRequest('http://localhost/api/guardian/students/stu-1/credentials', {
        method: 'PUT',
        headers: {
          Origin: 'http://localhost',
          cookie: `ep-student-session=${cookieStu1}`,
        },
        body: JSON.stringify({ username: 'hijack', pin: '739154' }),
      }),
      { params: Promise.resolve({ studentId: 'stu-1' }) }
    );
    expect(stuOnGuard.status).toBe(401);

    // 5. Cookie-authenticated mutation without same-origin header fails CSRF (403)
    const missingOriginSync = await startAttempt(
      new NextRequest('http://localhost/api/attempts', {
        method: 'POST',
        headers: { cookie: `ep-student-session=${cookieStu1}` },
        body: JSON.stringify({ paperId: 'aissee' }),
      })
    );
    expect(missingOriginSync.status).toBe(403);

    // 6. Spoofed userId/studentId on /api/attempts is rejected (403)
    const spoofedStart = await startAttempt(
      new NextRequest('http://localhost/api/attempts', {
        method: 'POST',
        headers: {
          Origin: 'http://localhost',
          cookie: `ep-student-session=${cookieStu1}`,
        },
        body: JSON.stringify({ paperId: 'aissee', studentId: 'stu-2' }),
      })
    );
    expect(spoofedStart.status).toBe(403);

    // 7. Student 1 starts attempt -> syncs -> Student 2 cannot sync/submit Student 1's attempt even knowing attemptId!
    const startRes = await startAttempt(
      new NextRequest('http://localhost/api/attempts', {
        method: 'POST',
        headers: {
          Origin: 'http://localhost',
          cookie: `ep-student-session=${cookieStu1}`,
        },
        body: JSON.stringify({ paperId: 'aissee' }),
      })
    );
    expect(startRes.status).toBe(201);
    const started = (await startRes.json()) as {
      attemptId: string;
      expiresAt: string;
      activeSessionToken: string;
      lastSyncVersion: number;
    };
    expect(activeWorld.attempts.get(started.attemptId)?.userId).toBe('stu-1');

    const crossStudentSync = await syncAttempt(
      new NextRequest(`http://localhost/api/attempts/${started.attemptId}/sync`, {
        method: 'PATCH',
        headers: {
          Origin: 'http://localhost',
          cookie: `ep-student-session=${cookieStu2}`,
        },
        body: JSON.stringify({
          sessionToken: started.activeSessionToken,
          expectedSyncVersion: started.lastSyncVersion,
          responses: { 'd0000000-0000-0000-0000-000000000001': 'B' },
        }),
      }),
      { params: Promise.resolve({ attemptId: started.attemptId }) }
    );
    expect(crossStudentSync.status).toBe(403);

    const crossStudentSubmit = await submitAttempt(
      new NextRequest(`http://localhost/api/attempts/${started.attemptId}/submit`, {
        method: 'POST',
        headers: {
          Origin: 'http://localhost',
          cookie: `ep-student-session=${cookieStu2}`,
        },
        body: JSON.stringify({
          idempotencyKey: 'cross-submit-1',
          sessionToken: started.activeSessionToken,
        }),
      }),
      { params: Promise.resolve({ attemptId: started.attemptId }) }
    );
    expect(crossStudentSubmit.status).toBe(403);

    // 8. Student 1 rotates cookie session; old token replay is 401; new cookie completes sync & submit
    const oldCookieStu1 = cookieStu1;
    const rotRes = await studentRotate(
      new NextRequest('http://localhost/api/auth/student/rotate', {
        method: 'POST',
        headers: {
          Origin: 'http://localhost',
          cookie: `ep-student-session=${oldCookieStu1}`,
        },
      })
    );
    expect(rotRes.status).toBe(200);
    cookieStu1 = extractCookieValueFromSetCookie(
      rotRes.headers.get('set-cookie'),
      'ep-student-session'
    );

    expect(
      (
        await studentSession(
          new NextRequest('http://localhost/api/auth/student/session', {
            headers: { cookie: `ep-student-session=${oldCookieStu1}` },
          })
        )
      ).status
    ).toBe(401);

    const syncRes = await syncAttempt(
      new NextRequest(`http://localhost/api/attempts/${started.attemptId}/sync`, {
        method: 'PATCH',
        headers: {
          Origin: 'http://localhost',
          cookie: `ep-student-session=${cookieStu1}`,
        },
        body: JSON.stringify({
          sessionToken: started.activeSessionToken,
          expectedSyncVersion: 0,
          responses: { 'd0000000-0000-0000-0000-000000000001': 'A' },
          paletteStatus: { 'd0000000-0000-0000-0000-000000000001': 'answered' },
        }),
      }),
      { params: Promise.resolve({ attemptId: started.attemptId }) }
    );
    expect(syncRes.status).toBe(200);

    const submitRes = await submitAttempt(
      new NextRequest(`http://localhost/api/attempts/${started.attemptId}/submit`, {
        method: 'POST',
        headers: {
          Origin: 'http://localhost',
          cookie: `ep-student-session=${cookieStu1}`,
          'Idempotency-Key': 'stu1-submit-1',
        },
        body: JSON.stringify({
          sessionToken: started.activeSessionToken,
          responses: { 'd0000000-0000-0000-0000-000000000001': 'A' },
          paletteStatus: { 'd0000000-0000-0000-0000-000000000001': 'answered' },
        }),
      }),
      { params: Promise.resolve({ attemptId: started.attemptId }) }
    );
    expect(submitRes.status).toBe(200);
    const evaluated = (await submitRes.json()) as { score: number; maxScore: number };
    expect(evaluated.score).toBe(3);
    expect(evaluated.maxScore).toBe(3);

    // 9. Consent withdrawal & deactivation immediately block active sessions; logout prevents reuse
    activeWorld.consents[1] = {
      ...activeWorld.consents[1]!,
      consentStatus: 'withdrawn',
      withdrawnAt: '2026-12-11T17:02:00.000Z',
    };
    const stu2AfterConsentWithdrawn = await startAttempt(
      new NextRequest('http://localhost/api/attempts', {
        method: 'POST',
        headers: {
          Origin: 'http://localhost',
          cookie: `ep-student-session=${cookieStu2}`,
        },
        body: JSON.stringify({ paperId: 'aissee' }),
      })
    );
    expect(stu2AfterConsentWithdrawn.status).toBe(403);

    const outRes = await studentLogout(
      new NextRequest('http://localhost/api/auth/student/logout', {
        method: 'POST',
        headers: {
          Origin: 'http://localhost',
          cookie: `ep-student-session=${cookieStu1}`,
        },
      })
    );
    expect(outRes.status).toBe(200);
    expect(outRes.headers.get('set-cookie')).toMatch(/Max-Age=0/i);

    const reuseAfterLogout = await studentSession(
      new NextRequest('http://localhost/api/auth/student/session', {
        headers: { cookie: `ep-student-session=${cookieStu1}` },
      })
    );
    expect(reuseAfterLogout.status).toBe(401);
  });

  it('rejects PIN reset sessions while preserving active exam attempt expiresAt and invalidates deactivated student', async () => {
    const { PUT: putCredentials } = await import(
      '@/app/api/guardian/students/[studentId]/credentials/route'
    );
    const { POST: studentLogin } = await import('@/app/api/auth/student/login/route');
    const { POST: startAttempt } = await import('@/app/api/attempts/route');
    const { GET: studentSession } = await import('@/app/api/auth/student/session/route');

    await putCredentials(
      new NextRequest('http://localhost/api/guardian/students/stu-1/credentials', {
        method: 'PUT',
        headers: { Origin: 'http://localhost', cookie: 'sb-access-token=guard-jwt-A' },
        body: JSON.stringify({ username: 'aarav.06', pin: '482915' }),
      }),
      { params: Promise.resolve({ studentId: 'stu-1' }) }
    );

    const login1 = await studentLogin(
      new NextRequest('http://localhost/api/auth/student/login', {
        method: 'POST',
        headers: { Origin: 'http://localhost' },
        body: JSON.stringify({ username: 'aarav.06', pin: '482915' }),
      })
    );
    const cookie1 = extractCookieValueFromSetCookie(
      login1.headers.get('set-cookie'),
      'ep-student-session'
    );

    const attRes = await startAttempt(
      new NextRequest('http://localhost/api/attempts', {
        method: 'POST',
        headers: {
          Origin: 'http://localhost',
          cookie: `ep-student-session=${cookie1}`,
        },
        body: JSON.stringify({ paperId: 'aissee' }),
      })
    );
    const started = (await attRes.json()) as { attemptId: string; expiresAt: string };

    // PIN reset revokes cookie1 immediately while attempt expiresAt stays intact
    await putCredentials(
      new NextRequest('http://localhost/api/guardian/students/stu-1/credentials', {
        method: 'PUT',
        headers: { Origin: 'http://localhost', cookie: 'sb-access-token=guard-jwt-A' },
        body: JSON.stringify({ username: 'aarav.06', pin: '739154' }),
      }),
      { params: Promise.resolve({ studentId: 'stu-1' }) }
    );
    expect(
      (
        await studentSession(
          new NextRequest('http://localhost/api/auth/student/session', {
            headers: { cookie: `ep-student-session=${cookie1}` },
          })
        )
      ).status
    ).toBe(401);
    expect(activeWorld.attempts.get(started.attemptId)?.expiresAt).toBe(started.expiresAt);

    // Re-login with new PIN -> deactivate student -> protected request blocked (403)
    const login2 = await studentLogin(
      new NextRequest('http://localhost/api/auth/student/login', {
        method: 'POST',
        headers: { Origin: 'http://localhost' },
        body: JSON.stringify({ username: 'aarav.06', pin: '739154' }),
      })
    );
    expect(login2.status).toBe(200);
    const cookie2 = extractCookieValueFromSetCookie(
      login2.headers.get('set-cookie'),
      'ep-student-session'
    );

    // Missing and malformed student cookies are rejected (401)
    expect(
      (await studentSession(new NextRequest('http://localhost/api/auth/student/session'))).status
    ).toBe(401);
    expect(
      (
        await studentSession(
          new NextRequest('http://localhost/api/auth/student/session', {
            headers: { cookie: 'ep-student-session=not-a-valid-token' },
          })
        )
      ).status
    ).toBe(401);

    // Deactivate student -> protected request blocked immediately (403)
    activeWorld.profiles.set('stu-1', {
      ...activeWorld.profiles.get('stu-1')!,
      accountStatus: 'deactivated',
    });
    expect(
      (
        await studentSession(
          new NextRequest('http://localhost/api/auth/student/session', {
            headers: { cookie: `ep-student-session=${cookie2}` },
          })
        )
      ).status
    ).toBe(403);

    // Reactivate student and verify exact session expiry boundary (now >= expiresAt -> 401)
    activeWorld.profiles.set('stu-1', {
      ...activeWorld.profiles.get('stu-1')!,
      accountStatus: 'active',
    });
    expect(
      (
        await studentSession(
          new NextRequest('http://localhost/api/auth/student/session', {
            headers: { cookie: `ep-student-session=${cookie2}` },
          })
        )
      ).status
    ).toBe(200);

    activeWorld.setNow('2026-12-11T19:00:00.000Z');
    expect(
      (
        await studentSession(
          new NextRequest('http://localhost/api/auth/student/session', {
            headers: { cookie: `ep-student-session=${cookie2}` },
          })
        )
      ).status
    ).toBe(401);
  });
});
