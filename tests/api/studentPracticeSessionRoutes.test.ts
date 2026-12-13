import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
vi.mock('server-only', () => ({}));

import {
  StudentAuthService,
  type StoredStudentAuthBundle,
  type StudentAuthRepository,
} from '@/src/application/services/studentAuthService';
import {
  StudentPracticeSessionService,
  type PracticeQuestionBankItem,
  type PracticeSessionRecord,
  type PracticeSessionRepository,
} from '@/src/application/services/studentPracticeSessionService';
import { hashSessionToken } from '@/src/infrastructure/auth/sessionTokens';
import type { AuthSession, ConsentRecord, IdentityAccount } from '@/src/domain/identity';
import { AttemptOwnershipError } from '@/src/domain/attempts';

function createPracticeRouteWorld() {
  const nowIso = '2026-12-13T18:30:00.000Z';
  const profiles = new Map<string, IdentityAccount>();
  const consents: ConsentRecord[] = [];
  const sessions = new Map<string, AuthSession>();
  const practiceSessions = new Map<string, PracticeSessionRecord>();

  profiles.set('stu-1', {
    id: 'stu-1',
    accountType: 'student',
    authProvider: 'local_pin',
    externalSubjectId: null,
    displayName: 'Aarav',
    targetClass: 6,
    birthYear: 2015,
    accountStatus: 'active',
    createdAt: '2026-12-11T15:00:00.000Z',
    updatedAt: '2026-12-11T15:00:00.000Z',
  });
  consents.push({
    id: 'cons-1',
    studentUserId: 'stu-1',
    guardianUserId: 'guard-1',
    consentVersion: 'v1.0',
    verificationMethod: 'statutory_dpdp_verified',
    legalAssuranceLevel: 'statutory_dpdp_verified',
    consentStatus: 'granted',
    grantedAt: '2026-12-11T15:00:00.000Z',
    withdrawnAt: null,
    withdrawalReason: null,
    evidenceMetadata: {},
  });

  const qBank: PracticeQuestionBankItem[] = [
    {
      questionId: 'q-math-1',
      questionVersionId: 'q-math-1-v1',
      questionNumber: 1,
      sectionName: 'Mathematics',
      questionText: 'What is 12 + 8?',
      diagramUrl: null,
      options: { A: '18', B: '20', C: '21', D: '24' },
      answerKeyId: 'ak-1',
      answerKeyRevision: 1,
      correctOption: 'B',
      marks: 3,
      negativeMarks: 0,
      explanation: '12 plus 8 equals 20.',
    },
  ];

  const authRepo: StudentAuthRepository = {
    async consumeRateLimitTx() {
      return { allowed: true, remainingAttempts: 10, retryAfterSeconds: 0 };
    },
    async setStudentCredentialsTx() {
      throw new Error('unused');
    },
    async guardianUnlockStudentTx() {
      throw new Error('unused');
    },
    async findStudentAuthBundleByUsername(): Promise<StoredStudentAuthBundle | null> {
      return null;
    },
    async recordLoginFailureTx() {},
    async issueStudentSessionTx() {
      throw new Error('unused');
    },
    async validateStudentSessionByHashTx({ tokenHash }) {
      const sess = Array.from(sessions.values()).find((s) => s.tokenHash === tokenHash);
      if (!sess) return null;
      const account = profiles.get(sess.userId)!;
      return {
        session: sess,
        account,
        roles: ['student'],
        consents: consents.filter((c) => c.studentUserId === account.id),
      };
    },
    async rotateStudentSessionTx() {
      throw new Error('unused');
    },
    async revokeStudentSessionByHashTx() {
      return { sessionRevoked: false, alreadyExpiredOrRevoked: false };
    },
  };

  function seedSession(userId: string, rawToken: string, expiresAt: string) {
    sessions.set(`sess-${rawToken}`, {
      id: `sess-${rawToken}`,
      userId,
      accountType: 'student',
      sessionKind: 'student_web',
      tokenHash: hashSessionToken(rawToken),
      issuedAt: '2026-12-13T17:00:00.000Z',
      expiresAt,
      revokedAt: null,
      revokedReason: null,
      lastSeenAt: '2026-12-13T17:00:00.000Z',
      deviceLabel: null,
    });
  }

  function createServiceForUser(actorUserId: string): StudentPracticeSessionService {
    const repo: PracticeSessionRepository = {
      startOrResumeSessionTx: async (params) => {
        if (params.studentUserId !== actorUserId) throw new AttemptOwnershipError('Forbidden');
        const created: PracticeSessionRecord = {
          id: params.newSessionId,
          userId: actorUserId,
          examId: 'exam-aissee',
          examSlug: params.examSlug,
          examName: 'AISSEE',
          targetClass: params.targetClass,
          subjectId: params.subjectId,
          subjectSlug: 'mathematics',
          subjectName: 'Mathematics',
          status: 'IN_PROGRESS',
          submissionReason: null,
          questionCount: 1,
          durationMinutes: 10,
          startedAt: nowIso,
          expiresAt: '2026-12-13T18:40:00.000Z',
          submittedAt: null,
          evaluatedAt: null,
          activeSessionToken: params.newSessionToken,
          questionOrder: ['q-math-1'],
          questionOptionOrders: { 'q-math-1': ['D', 'B', 'A', 'C'] },
          responses: {},
          lastSyncVersion: 0,
          submitIdempotencyKey: null,
          submitRequestHash: null,
          totalScore: 0,
          rawScore: 0,
          maxScore: 3,
          percentage: 0,
          accuracy: 0,
          correctCount: 0,
          incorrectCount: 0,
          unansweredCount: 0,
          items: [
            {
              questionId: 'q-math-1',
              questionVersionId: 'q-math-1-v1',
              position: 1,
              selectedOption: null,
              answerKeyId: null,
              answerKeyRevision: null,
              status: null,
              isCorrect: null,
              marksAwarded: 0,
              maxMarks: 3,
            },
          ],
        };
        practiceSessions.set(created.id, created);
        return { resumed: false, session: created };
      },
      getSessionByIdForOwner: async (sessionId, userId) => {
        const found = practiceSessions.get(sessionId);
        if (!found) return null;
        if (found.userId !== userId) throw new AttemptOwnershipError('Forbidden');
        return found;
      },
      loadPinnedPublicQuestions: async () => qBank,
      loadPinnedAnswerKeysForEvaluation: async () => qBank,
      syncResponsesTx: async (params) => {
        const s = practiceSessions.get(params.sessionId)!;
        const updated: PracticeSessionRecord = {
          ...s,
          responses: params.responses,
          lastSyncVersion: s.lastSyncVersion + 1,
        };
        practiceSessions.set(s.id, updated);
        return {
          sessionId: s.id,
          lastSyncVersion: updated.lastSyncVersion,
          syncedAt: nowIso,
          expiresAt: s.expiresAt,
        };
      },
      finalizeEvaluationTx: async (params) => {
        const s = practiceSessions.get(params.sessionId)!;
        const finalized: PracticeSessionRecord = {
          ...s,
          status: 'EVALUATED',
          submissionReason: params.submissionReason,
          submittedAt: nowIso,
          evaluatedAt: nowIso,
          submitIdempotencyKey: params.idempotencyKey,
          submitRequestHash: params.requestHash,
          responses: params.responses,
          totalScore: params.totalScore,
          rawScore: params.rawScore,
          maxScore: params.maxScore,
          percentage: params.percentage,
          accuracy: params.accuracy,
          correctCount: params.correctCount,
          incorrectCount: params.incorrectCount,
          unansweredCount: params.unansweredCount,
          items: params.items,
        };
        practiceSessions.set(s.id, finalized);
        return { outcome: 'EVALUATED', session: finalized };
      },
    };
    return new StudentPracticeSessionService(repo, () => new Date(nowIso));
  }

  return {
    authService: new StudentAuthService(authRepo, { nowProvider: () => nowIso }),
    seedSession,
    createServiceForUser,
  };
}

let world = createPracticeRouteWorld();

vi.mock('@/lib/supabaseServer', () => ({
  isSupabaseServerConfigured: () => true,
  isServiceRoleConfigured: () => true,
  createPublicServerSupabaseClient: vi.fn(),
  createPrivilegedServiceRoleClient: vi.fn(),
  createUserScopedSupabaseClient: vi.fn(),
  extractBearerToken: (h: string | null | undefined) =>
    h?.startsWith('Bearer ') ? h.slice(7).trim() || null : null,
}));

vi.mock('@/src/infrastructure/supabase/studentAuthRepository', () => ({
  SupabaseStudentAuthRepository: vi.fn(),
  createStudentAuthService: () => world.authService,
}));

vi.mock('@/src/infrastructure/supabase/studentPracticeSessionRepository', () => ({
  SupabaseStudentPracticeSessionRepository: vi.fn(),
  createStudentPracticeSessionServiceForUser: (actorUserId: string) =>
    world.createServiceForUser(actorUserId),
}));

import { POST as startPractice } from '@/app/api/student/practice-sessions/route';
import { GET as getPracticeSession } from '@/app/api/student/practice-sessions/[sessionId]/route';
import { PATCH as syncPractice } from '@/app/api/student/practice-sessions/[sessionId]/sync/route';
import { POST as submitPractice } from '@/app/api/student/practice-sessions/[sessionId]/submit/route';

describe('Phase 3.3.3.3 Student Practice Session API Routes (TDD)', () => {
  const origEnv = { ...process.env };

  beforeEach(() => {
    process.env = {
      ...origEnv,
      NODE_ENV: 'test',
      APP_BASE_URL: 'http://localhost',
      STUDENT_SESSION_SECRET: 'u'.repeat(64),
    };
    world = createPracticeRouteWorld();
  });

  afterEach(() => {
    process.env = { ...origEnv };
  });

  it('enforces CSRF, auth, anti-spoofing, pre-eval key isolation, sync, and server evaluation', async () => {
    const rawToken = 'practice-route-tok';
    world.seedSession('stu-1', rawToken, '2026-12-13T20:00:00.000Z');

    // Cross-origin CSRF blocked -> 403
    const csrfRes = await startPractice(
      new NextRequest('http://localhost/api/student/practice-sessions', {
        method: 'POST',
        headers: {
          origin: 'https://evil.example',
          cookie: `ep-student-session=${rawToken}`,
        },
        body: JSON.stringify({ examSlug: 'aissee', subjectId: 'subj-math' }),
      })
    );
    expect(csrfRes.status).toBe(403);

    // Spoofed studentId rejected -> 403
    const spoofRes = await startPractice(
      new NextRequest('http://localhost/api/student/practice-sessions', {
        method: 'POST',
        headers: {
          origin: 'http://localhost',
          cookie: `ep-student-session=${rawToken}`,
        },
        body: JSON.stringify({
          examSlug: 'aissee',
          subjectId: 'subj-math',
          studentId: 'stu-other',
        }),
      })
    );
    expect(spoofRes.status).toBe(403);

    // Valid start -> 201 + no-store
    const startRes = await startPractice(
      new NextRequest('http://localhost/api/student/practice-sessions', {
        method: 'POST',
        headers: {
          origin: 'http://localhost',
          cookie: `ep-student-session=${rawToken}`,
        },
        body: JSON.stringify({ examSlug: 'aissee', subjectId: 'subj-math', questionCount: 5 }),
      })
    );
    expect(startRes.status).toBe(201);
    expect(startRes.headers.get('Cache-Control')).toBe('no-store');
    const started = await startRes.json();

    // GET session bundle returns question + frozen option order with ZERO answer keys before eval
    const getRes = await getPracticeSession(
      new NextRequest(`http://localhost/api/student/practice-sessions/${started.sessionId}`, {
        headers: { cookie: `ep-student-session=${rawToken}` },
      }),
      { params: Promise.resolve({ sessionId: started.sessionId }) }
    );
    expect(getRes.status).toBe(200);
    expect(getRes.headers.get('Cache-Control')).toBe('no-store');
    const bundleJson = await getRes.json();
    expect(bundleJson.questions).toHaveLength(1);
    expect(bundleJson.questionOptionOrders['q-math-1']).toEqual(['D', 'B', 'A', 'C']);
    expect(JSON.stringify(bundleJson)).not.toContain('correctOption');
    expect(JSON.stringify(bundleJson)).not.toContain('12 plus 8 equals 20');

    // Sync answer
    const syncRes = await syncPractice(
      new NextRequest(
        `http://localhost/api/student/practice-sessions/${started.sessionId}/sync`,
        {
          method: 'PATCH',
          headers: {
            origin: 'http://localhost',
            cookie: `ep-student-session=${rawToken}`,
          },
          body: JSON.stringify({
            sessionToken: started.activeSessionToken,
            expectedSyncVersion: 0,
            responses: { 'q-math-1': 'B' },
          }),
        }
      ),
      { params: Promise.resolve({ sessionId: started.sessionId }) }
    );
    expect(syncRes.status).toBe(200);
    const syncJson = await syncRes.json();
    expect(syncJson.lastSyncVersion).toBe(1);

    // Submit & evaluate on server
    const submitRes = await submitPractice(
      new NextRequest(
        `http://localhost/api/student/practice-sessions/${started.sessionId}/submit`,
        {
          method: 'POST',
          headers: {
            origin: 'http://localhost',
            cookie: `ep-student-session=${rawToken}`,
          },
          body: JSON.stringify({
            sessionToken: started.activeSessionToken,
            idempotencyKey: 'sub-idem-1',
            responses: { 'q-math-1': 'B' },
          }),
        }
      ),
      { params: Promise.resolve({ sessionId: started.sessionId }) }
    );
    expect(submitRes.status).toBe(200);
    expect(submitRes.headers.get('Cache-Control')).toBe('no-store');
    const reviewJson = await submitRes.json();
    expect(reviewJson.score).toBe(3);
    expect(reviewJson.accuracy).toBe(100);
    expect(reviewJson.items[0].correctOption).toBe('B');
  });
});
