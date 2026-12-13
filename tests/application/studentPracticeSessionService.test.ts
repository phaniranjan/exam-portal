import { describe, expect, it, vi } from 'vitest';
vi.mock('server-only', () => ({}));

import type { StudentPrincipalDto } from '@/src/application/dto/studentAuth';
import {
  InvalidPracticeSessionInputError,
  PracticeSessionConflictError,
  PracticeSessionExpiredError,
  PracticeSessionNotFoundError,
  StudentPracticeSessionService,
  type PracticeQuestionBankItem,
  type PracticeSessionRecord,
  type PracticeSessionRepository,
} from '@/src/application/services/studentPracticeSessionService';
import { StudentAuthForbiddenError } from '@/src/application/services/studentAuthService';
import { AttemptOwnershipError } from '@/src/domain/attempts';

function makeStudent(overrides: Partial<StudentPrincipalDto> = {}): StudentPrincipalDto {
  return {
    id: 'stu-1',
    displayName: 'Aarav Sharma',
    targetClass: 6,
    accountType: 'student',
    accountStatus: 'active',
    roles: ['student'],
    ...overrides,
  };
}

function makeBankQuestion(
  id: string,
  correctOption: 'A' | 'B' | 'C' | 'D' = 'A',
  marks = 3
): PracticeQuestionBankItem {
  return {
    questionId: id,
    questionVersionId: `${id}-v1`,
    questionNumber: 1,
    sectionName: 'Mathematics',
    questionText: `Question ${id}`,
    diagramUrl: null,
    options: { A: '1', B: '2', C: '3', D: '4' },
    answerKeyId: `${id}-ak1`,
    answerKeyRevision: 1,
    correctOption,
    marks,
    negativeMarks: 1,
    explanation: `Explanation for ${id}`,
  };
}

describe('Phase 3.3.3.3 StudentPracticeSessionService (TDD)', () => {
  it('starts a session with frozen order, hides answer keys before evaluation, syncs monotonically, and evaluates server-side', async () => {
    let nowMs = Date.parse('2026-12-13T18:00:00.000Z');
    const sessions = new Map<string, PracticeSessionRecord>();
    const bankQuestions = new Map<string, PracticeQuestionBankItem>([
      ['q-1', makeBankQuestion('q-1', 'A', 3)],
      ['q-2', makeBankQuestion('q-2', 'B', 3)],
    ]);

    const repo: PracticeSessionRepository = {
      startOrResumeSessionTx: async (params) => {
        const existing = Array.from(sessions.values()).find(
          (s) =>
            s.userId === params.studentUserId &&
            s.subjectId === params.subjectId &&
            s.status === 'IN_PROGRESS'
        );
        if (existing) {
          return { resumed: true, session: existing };
        }
        const created: PracticeSessionRecord = {
          id: params.newSessionId,
          userId: params.studentUserId,
          examId: 'exam-aissee',
          examSlug: params.examSlug,
          examName: 'AISSEE',
          targetClass: params.targetClass,
          subjectId: params.subjectId,
          subjectSlug: 'mathematics',
          subjectName: 'Mathematics',
          status: 'IN_PROGRESS',
          submissionReason: null,
          questionCount: 2,
          durationMinutes: 10,
          startedAt: new Date(nowMs).toISOString(),
          expiresAt: new Date(nowMs + 10 * 60_000).toISOString(),
          submittedAt: null,
          evaluatedAt: null,
          activeSessionToken: params.newSessionToken,
          questionOrder: ['q-2', 'q-1'],
          questionOptionOrders: {
            'q-2': ['D', 'B', 'A', 'C'],
            'q-1': ['C', 'A', 'D', 'B'],
          },
          responses: {},
          lastSyncVersion: 0,
          submitIdempotencyKey: null,
          submitRequestHash: null,
          totalScore: 0,
          rawScore: 0,
          maxScore: 6,
          percentage: 0,
          accuracy: 0,
          correctCount: 0,
          incorrectCount: 0,
          unansweredCount: 0,
          items: [
            {
              questionId: 'q-2',
              questionVersionId: 'q-2-v1',
              position: 1,
              selectedOption: null,
              answerKeyId: null,
              answerKeyRevision: null,
              status: null,
              isCorrect: null,
              marksAwarded: 0,
              maxMarks: 3,
            },
            {
              questionId: 'q-1',
              questionVersionId: 'q-1-v1',
              position: 2,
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
        sessions.set(created.id, created);
        return { resumed: false, session: created };
      },
      getSessionByIdForOwner: async (sessionId, userId) => {
        const sess = sessions.get(sessionId);
        if (!sess) return null;
        if (sess.userId !== userId) throw new AttemptOwnershipError('Forbidden');
        return sess;
      },
      loadPinnedPublicQuestions: async (sessionId) => {
        const sess = sessions.get(sessionId)!;
        return sess.questionOrder.map((qid, i) => ({
          ...bankQuestions.get(qid)!,
          questionNumber: i + 1,
        }));
      },
      loadPinnedAnswerKeysForEvaluation: async (sessionId) => {
        const sess = sessions.get(sessionId)!;
        return sess.questionOrder.map((qid, i) => ({
          ...bankQuestions.get(qid)!,
          questionNumber: i + 1,
        }));
      },
      syncResponsesTx: async (params) => {
        const sess = sessions.get(params.sessionId)!;
        if (sess.userId !== params.studentUserId) {
          throw new AttemptOwnershipError('Forbidden');
        }
        if (sess.activeSessionToken !== params.sessionToken) {
          throw new PracticeSessionConflictError('Session token mismatch.');
        }
        if (sess.lastSyncVersion !== params.expectedSyncVersion) {
          throw new PracticeSessionConflictError('Stale sync version.');
        }
        if (nowMs >= Date.parse(sess.expiresAt)) {
          throw new PracticeSessionExpiredError('Practice session deadline has expired.');
        }
        const updated: PracticeSessionRecord = {
          ...sess,
          responses: params.responses,
          lastSyncVersion: sess.lastSyncVersion + 1,
        };
        sessions.set(sess.id, updated);
        return {
          sessionId: sess.id,
          lastSyncVersion: updated.lastSyncVersion,
          syncedAt: new Date(nowMs).toISOString(),
          expiresAt: sess.expiresAt,
        };
      },
      finalizeEvaluationTx: async (params) => {
        const sess = sessions.get(params.sessionId)!;
        if (sess.status === 'EVALUATED') {
          if (
            sess.submitIdempotencyKey === params.idempotencyKey &&
            sess.submitRequestHash === params.requestHash
          ) {
            return { outcome: 'IDEMPOTENT_REPLAY', session: sess };
          }
          throw new PracticeSessionConflictError('Already evaluated with another key.');
        }
        const finalized: PracticeSessionRecord = {
          ...sess,
          status: 'EVALUATED',
          submissionReason: params.submissionReason,
          submittedAt: new Date(nowMs).toISOString(),
          evaluatedAt: new Date(nowMs).toISOString(),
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
        sessions.set(sess.id, finalized);
        return { outcome: 'EVALUATED', session: finalized };
      },
    };

    const service = new StudentPracticeSessionService(repo, () => new Date(nowMs));

    // Start new session
    const started = await service.startOrResumeSession(makeStudent(), {
      examSlug: 'aissee',
      subjectId: 'subj-math',
      questionCount: 2,
    });
    expect(started.resumed).toBe(false);
    expect(started.questionOrder).toEqual(['q-2', 'q-1']);
    expect(started.questionOptionOrders['q-2']).toEqual(['D', 'B', 'A', 'C']);

    // Resuming returns same frozen session
    const resumed = await service.startOrResumeSession(makeStudent(), {
      examSlug: 'aissee',
      subjectId: 'subj-math',
      questionCount: 2,
    });
    expect(resumed.resumed).toBe(true);
    expect(resumed.sessionId).toBe(started.sessionId);

    // Pre-evaluation GET returns public questions with ZERO answer keys or explanations
    const bundle = await service.getSessionBundle(makeStudent(), started.sessionId);
    expect(bundle.status).toBe('IN_PROGRESS');
    expect(bundle.review).toBeNull();
    const serializedBundle = JSON.stringify(bundle);
    expect(serializedBundle).not.toContain('correctOption');
    expect(serializedBundle).not.toContain('Explanation for');

    // Sync responses atomically
    nowMs += 30_000;
    const synced = await service.syncResponses(makeStudent(), {
      sessionId: started.sessionId,
      sessionToken: started.activeSessionToken,
      expectedSyncVersion: 0,
      responses: { 'q-2': 'B' },
    });
    expect(synced.lastSyncVersion).toBe(1);

    // Stale version fails with conflict
    await expect(
      service.syncResponses(makeStudent(), {
        sessionId: started.sessionId,
        sessionToken: started.activeSessionToken,
        expectedSyncVersion: 0,
        responses: { 'q-2': 'A' },
      })
    ).rejects.toThrow(PracticeSessionConflictError);

    // Server-side evaluation grades q-2='B' (correct: +3) and q-1 unanswered (0) => 3/6 = 50% score, 100% accuracy
    nowMs += 30_000;
    const evaluated = await service.submitAndEvaluateSession(makeStudent(), {
      sessionId: started.sessionId,
      sessionToken: started.activeSessionToken,
      idempotencyKey: 'idem-1',
      responses: { 'q-2': 'B' },
    });
    expect(evaluated.status).toBe('EVALUATED');
    expect(evaluated.score).toBe(3);
    expect(evaluated.maxScore).toBe(6);
    expect(evaluated.accuracy).toBe(100);
    expect(evaluated.items[0]!.correctOption).toBe('B');
    expect(evaluated.items[0]!.explanation).toContain('Explanation for q-2');

    // Idempotent replay with same key + payload succeeds cleanly
    const replay = await service.submitAndEvaluateSession(makeStudent(), {
      sessionId: started.sessionId,
      sessionToken: started.activeSessionToken,
      idempotencyKey: 'idem-1',
      responses: { 'q-2': 'B' },
    });
    expect(replay.score).toBe(3);

    // Different key on already evaluated session fails
    await expect(
      service.submitAndEvaluateSession(makeStudent(), {
        sessionId: started.sessionId,
        sessionToken: started.activeSessionToken,
        idempotencyKey: 'idem-different',
        responses: { 'q-2': 'B' },
      })
    ).rejects.toThrow(PracticeSessionConflictError);
  });

  it('handles expiry auto-finalization of last synced responses and validates inputs/authorization', async () => {
    const nowMs = Date.parse('2026-12-13T18:00:00.000Z');
    const expiredSess: PracticeSessionRecord = {
      id: 'sess-exp',
      userId: 'stu-1',
      examId: 'exam-aissee',
      examSlug: 'aissee',
      examName: 'AISSEE',
      targetClass: 6,
      subjectId: 'subj-math',
      subjectSlug: 'mathematics',
      subjectName: 'Mathematics',
      status: 'IN_PROGRESS',
      submissionReason: null,
      questionCount: 1,
      durationMinutes: 10,
      startedAt: '2026-12-13T17:45:00.000Z',
      expiresAt: '2026-12-13T17:55:00.000Z',
      submittedAt: null,
      evaluatedAt: null,
      activeSessionToken: 'tok-exp',
      questionOrder: ['q-1'],
      questionOptionOrders: { 'q-1': ['A', 'B', 'C', 'D'] },
      responses: { 'q-1': 'A' },
      lastSyncVersion: 1,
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
          questionId: 'q-1',
          questionVersionId: 'q-1-v1',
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

    const finalizeSpy = vi.fn(async (params) => ({
      outcome: 'EVALUATED' as const,
      session: {
        ...expiredSess,
        status: 'EVALUATED' as const,
        submissionReason: params.submissionReason,
        totalScore: params.totalScore,
        rawScore: params.rawScore,
        maxScore: params.maxScore,
        percentage: params.percentage,
        accuracy: params.accuracy,
        correctCount: params.correctCount,
        incorrectCount: params.incorrectCount,
        unansweredCount: params.unansweredCount,
        submittedAt: new Date(nowMs).toISOString(),
        evaluatedAt: new Date(nowMs).toISOString(),
        items: params.items,
      },
    }));

    const repo: PracticeSessionRepository = {
      startOrResumeSessionTx: vi.fn(),
      getSessionByIdForOwner: async (id) => (id === 'sess-exp' ? expiredSess : null),
      loadPinnedPublicQuestions: async () => [makeBankQuestion('q-1', 'A', 3)],
      loadPinnedAnswerKeysForEvaluation: async () => [makeBankQuestion('q-1', 'A', 3)],
      syncResponsesTx: vi.fn(),
      finalizeEvaluationTx: finalizeSpy,
    };

    const service = new StudentPracticeSessionService(repo, () => new Date(nowMs));

    // Submission after expiresAt evaluates ONLY server-synced responses ('A') under TIME_EXPIRED, ignoring unsaved client overrides ('D')
    const expiredReview = await service.submitAndEvaluateSession(makeStudent(), {
      sessionId: 'sess-exp',
      sessionToken: 'tok-exp',
      idempotencyKey: 'idem-exp',
      responses: { 'q-1': 'D' },
    });
    expect(expiredReview.submissionReason).toBe('TIME_EXPIRED');
    expect(expiredReview.score).toBe(3);
    expect(finalizeSpy.mock.calls[0]![0].responses).toEqual({ 'q-1': 'A' });

    await expect(
      service.startOrResumeSession(makeStudent(), {
        examSlug: 'aissee',
        subjectId: 'subj-math',
        questionCount: 99,
      })
    ).rejects.toThrow(InvalidPracticeSessionInputError);

    await expect(
      service.startOrResumeSession(makeStudent({ accountStatus: 'suspended' }), {
        examSlug: 'aissee',
        subjectId: 'subj-math',
      })
    ).rejects.toThrow(StudentAuthForbiddenError);

    await expect(
      service.getSessionBundle(makeStudent(), 'missing-id')
    ).rejects.toThrow(PracticeSessionNotFoundError);
  });

  it('auto-finalizes an expired active session without a session token even when app clock lags behind DB clock', async () => {
    const laggingAppClock = Date.parse('2026-12-13T18:09:58.000Z');
    const expiredSess: PracticeSessionRecord = {
      id: 'sess-stale',
      userId: 'stu-1',
      examId: 'exam-aissee',
      examSlug: 'aissee',
      examName: 'AISSEE',
      targetClass: 6,
      subjectId: 'subj-math',
      subjectSlug: 'mathematics',
      subjectName: 'Mathematics',
      status: 'IN_PROGRESS',
      submissionReason: null,
      questionCount: 1,
      durationMinutes: 10,
      startedAt: '2026-12-13T18:00:00.000Z',
      expiresAt: '2026-12-13T18:10:00.000Z',
      submittedAt: null,
      evaluatedAt: null,
      activeSessionToken: 'tok-stale',
      questionOrder: ['q-1'],
      questionOptionOrders: { 'q-1': ['A', 'B', 'C', 'D'] },
      responses: { 'q-1': 'A' },
      lastSyncVersion: 1,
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
          questionId: 'q-1',
          questionVersionId: 'q-1-v1',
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

    const freshSess: PracticeSessionRecord = {
      ...expiredSess,
      id: 'sess-fresh',
      startedAt: '2026-12-13T18:10:01.000Z',
      expiresAt: '2026-12-13T18:20:01.000Z',
      activeSessionToken: 'tok-fresh',
      responses: {},
      lastSyncVersion: 0,
    };

    const sessions = new Map<string, PracticeSessionRecord>([['sess-stale', expiredSess]]);
    const startSpy = vi.fn(async () => {
      if (sessions.get('sess-stale')?.status === 'IN_PROGRESS') {
        throw new PracticeSessionExpiredError(
          'Practice session "sess-stale" has expired at 18:10:00 (db_now=18:10:01)',
          'sess-stale'
        );
      }
      sessions.set(freshSess.id, freshSess);
      return { resumed: false, session: freshSess };
    });

    const finalizeSpy = vi.fn(async (params) => {
      const finalized: PracticeSessionRecord = {
        ...expiredSess,
        status: 'EVALUATED',
        submissionReason: params.submissionReason,
        submittedAt: '2026-12-13T18:10:01.000Z',
        evaluatedAt: '2026-12-13T18:10:01.000Z',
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
      sessions.set('sess-stale', finalized);
      return { outcome: 'EVALUATED' as const, session: finalized };
    });

    const repo: PracticeSessionRepository = {
      startOrResumeSessionTx: startSpy,
      getSessionByIdForOwner: async (id) => sessions.get(id) ?? null,
      loadPinnedPublicQuestions: async () => [makeBankQuestion('q-1', 'A', 3)],
      loadPinnedAnswerKeysForEvaluation: async () => [makeBankQuestion('q-1', 'A', 3)],
      syncResponsesTx: vi.fn(),
      finalizeEvaluationTx: finalizeSpy,
    };

    const service = new StudentPracticeSessionService(repo, () => new Date(laggingAppClock));
    const started = await service.startOrResumeSession(makeStudent(), {
      examSlug: 'aissee',
      subjectId: 'subj-math',
      questionCount: 1,
    });

    expect(startSpy).toHaveBeenCalledTimes(2);
    expect(finalizeSpy).toHaveBeenCalledTimes(1);
    expect(finalizeSpy.mock.calls[0]![0]).toMatchObject({
      sessionId: 'sess-stale',
      submissionReason: 'TIME_EXPIRED',
      sessionToken: undefined,
      idempotencyKey: 'auto-expire-sess-stale',
      responses: { 'q-1': 'A' },
      totalScore: 3,
    });
    expect(started.sessionId).toBe('sess-fresh');
    expect(started.resumed).toBe(false);
  });
});
