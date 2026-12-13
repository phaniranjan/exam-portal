import { describe, expect, it, vi } from 'vitest';
vi.mock('server-only', () => ({}));

import {
  AttemptSubmissionService,
  InvalidSubmissionInputError,
  PaperNotFoundError,
  type AttemptSubmissionRepository,
  type StoredAttemptRecord,
  type StoredPaperRecord,
} from '@/src/application/services/attemptSubmissionService';
import { StudentAuthForbiddenError } from '@/src/application/services/studentAuthService';
import { AttemptExpiredError } from '@/src/domain/attempts';

function createStartRaceWorld(initialNowIso = '2026-12-13T12:00:00.000Z') {
  let nowIso = initialNowIso;
  let seq = 0;

  const paper: StoredPaperRecord = {
    id: 'mock-paper-1',
    examId: 'exam-aissee',
    examSlug: null,
    title: 'AISSEE Class 6 Mock 1',
    durationMinutes: 150,
    totalMarks: 300,
    targetClass: 6,
    isPublished: true,
    isStudentVisible: true,
    paperOrigin: 'GENERATED_MOCK',
  };

  const attempts = new Map<string, StoredAttemptRecord>();
  const finalizeCalls: string[] = [];
  let forceDbExpiryOnce = false;

  const repo: AttemptSubmissionRepository = {
    async findPublishedPaperByIdentifier(identifier) {
      if (identifier !== paper.id) return null;
      return { ...paper };
    },
    async findAttemptById(id) {
      return attempts.get(id) ?? null;
    },
    async findActiveAttemptForUserPaper(userId, paperId) {
      return (
        Array.from(attempts.values()).find(
          (a) =>
            a.userId === userId &&
            a.paperId === paperId &&
            (a.status === 'CREATED' || a.status === 'IN_PROGRESS')
        ) ?? null
      );
    },
    async findAttemptByUserIdempotencyKey() {
      return null;
    },
    async startOrResumeAttemptTx(input) {
      if (forceDbExpiryOnce) {
        forceDbExpiryOnce = false;
        throw new AttemptExpiredError('Attempt expired at DB lock check');
      }
      const existing = Array.from(attempts.values()).find(
        (a) =>
          a.userId === input.userId &&
          a.paperId === input.paperId &&
          (a.status === 'CREATED' || a.status === 'IN_PROGRESS')
      );
      if (existing) {
        return { attempt: { ...existing }, resumed: true };
      }
      const startedAt = nowIso;
      const expiresAt = new Date(
        Date.parse(startedAt) + input.durationMinutes * 60_000
      ).toISOString();
      const created: StoredAttemptRecord = {
        id: input.attemptId,
        userId: input.userId,
        paperId: input.paperId,
        status: 'IN_PROGRESS',
        durationMinutes: input.durationMinutes,
        createdAt: startedAt,
        startedAt,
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
        questionOrder: ['q-3', 'q-1', 'q-2'],
        questionOptionOrders: {
          'q-3': ['D', 'A', 'C', 'B'],
          'q-1': ['B', 'C', 'A', 'D'],
          'q-2': ['C', 'D', 'B', 'A'],
        },
        score: 0,
        maxScore: paper.totalMarks,
        isSubmitted: false,
        completedAt: null,
      };
      attempts.set(created.id, created);
      return { attempt: { ...created }, resumed: false };
    },
    async resumeExistingAttemptTx(input) {
      if (forceDbExpiryOnce) {
        forceDbExpiryOnce = false;
        throw new AttemptExpiredError('Attempt expired at DB lock check');
      }
      const existing = Array.from(attempts.values()).find(
        (a) =>
          a.userId === input.userId &&
          a.paperId === input.paperId &&
          a.status === 'IN_PROGRESS'
      );
      if (!existing || existing.id !== input.expectedAttemptId) {
        throw new AttemptExpiredError('Requested attempt is no longer active');
      }
      return { attempt: { ...existing }, resumed: true };
    },
    async syncAttemptResponsesTx() {
      throw new Error('unused');
    },
    async listPaperQuestionsWithCurrentAnswerKeys() {
      return [
        {
          id: 'q-1',
          paperId: paper.id,
          questionNumber: 1,
          section: 'Mathematics',
          questionText: 'Q1',
          options: { A: '1', B: '2', C: '3', D: '4' },
          answerKeyId: 'k-1',
          answerKeyRevision: 1,
          correctOption: 'A',
          marks: 2,
          negativeMarks: 0,
          explanation: null,
        },
      ];
    },
    async finalizeAttemptSubmissionAndEvaluationTx(input) {
      finalizeCalls.push(input.attemptId);
      const curr = attempts.get(input.attemptId)!;
      const updated: StoredAttemptRecord = {
        ...curr,
        status: 'EVALUATED',
        submissionReason: input.submissionReason,
        submittedAt: nowIso,
        evaluatedAt: nowIso,
        score: input.result.totalScore,
        isSubmitted: true,
        completedAt: nowIso,
      };
      attempts.set(curr.id, updated);
      return {
        outcome: 'EVALUATED',
        attempt: updated,
      };
    },
    async getCurrentEvaluationReview() {
      return {
        attemptId: 'att',
        paperId: paper.id,
        score: 0,
        maxScore: 2,
        percentage: 0,
        correctCount: 0,
        incorrectCount: 0,
        unansweredCount: 1,
        timeTakenSeconds: 10,
        answerKey: [],
      };
    },
  };

  return {
    paper,
    attempts,
    finalizeCalls,
    setNow: (iso: string) => {
      nowIso = iso;
    },
    triggerNextTxExpiry: () => {
      forceDbExpiryOnce = true;
    },
    service: new AttemptSubmissionService(repo, {
      now: () => new Date(nowIso),
      generateId: () => `id-${++seq}`,
    }),
  };
}

describe('Phase 3.2.3 Mock Start/Resume edge cases (TDD)', () => {
  it('returns identical attemptId and frozen questionOrder/questionOptionOrders on duplicate or concurrent start', async () => {
    const world = createStartRaceWorld();

    const first = await world.service.startOrResumeAttempt({
      actorUserId: 'stu-1',
      actorTargetClass: 6,
      paperIdentifier: 'mock-paper-1',
      intent: 'start',
    });
    expect(first.resumed).toBe(false);
    expect(first.questionOrder).toEqual(['q-3', 'q-1', 'q-2']);
    expect(first.questionOptionOrders).toEqual({
      'q-3': ['D', 'A', 'C', 'B'],
      'q-1': ['B', 'C', 'A', 'D'],
      'q-2': ['C', 'D', 'B', 'A'],
    });

    const second = await world.service.startOrResumeAttempt({
      actorUserId: 'stu-1',
      actorTargetClass: 6,
      paperIdentifier: 'mock-paper-1',
      intent: 'start',
    });
    expect(second.resumed).toBe(true);
    expect(second.attemptId).toBe(first.attemptId);
    expect(second.questionOrder).toEqual(first.questionOrder);
    expect(second.questionOptionOrders).toEqual(first.questionOptionOrders);
    expect(world.attempts.size).toBe(1);
  });

  it('rejects resume intent with AttemptExpiredError and finalizes expired attempt cleanly', async () => {
    const world = createStartRaceWorld('2026-12-13T12:00:00.000Z');
    const started = await world.service.startOrResumeAttempt({
      actorUserId: 'stu-1',
      actorTargetClass: 6,
      paperIdentifier: 'mock-paper-1',
      intent: 'start',
    });

    // Advance clock past 150m deadline
    world.setNow('2026-12-13T14:30:00.000Z');

    await expect(
      world.service.startOrResumeAttempt({
        actorUserId: 'stu-1',
        actorTargetClass: 6,
        paperIdentifier: 'mock-paper-1',
        intent: 'resume',
        expectedAttemptId: started.attemptId,
      })
    ).rejects.toBeInstanceOf(AttemptExpiredError);

    expect(world.finalizeCalls).toContain(started.attemptId);
    expect(world.attempts.get(started.attemptId)?.status).toBe('EVALUATED');

    // Explicit fresh start after expiry starts a new attempt cleanly
    const fresh = await world.service.startOrResumeAttempt({
      actorUserId: 'stu-1',
      actorTargetClass: 6,
      paperIdentifier: 'mock-paper-1',
      intent: 'start',
    });
    expect(fresh.resumed).toBe(false);
    expect(fresh.attemptId).not.toBe(started.attemptId);
  });

  it('rejects hidden visibility, unpublished papers, and mismatched targetClass', async () => {
    const world = createStartRaceWorld();

    await expect(
      world.service.startOrResumeAttempt({
        actorUserId: 'stu-1',
        actorTargetClass: 9,
        paperIdentifier: 'mock-paper-1',
      })
    ).rejects.toBeInstanceOf(StudentAuthForbiddenError);

    world.paper.isStudentVisible = false;
    await expect(
      world.service.startOrResumeAttempt({
        actorUserId: 'stu-1',
        actorTargetClass: 6,
        paperIdentifier: 'mock-paper-1',
      })
    ).rejects.toBeInstanceOf(PaperNotFoundError);

    world.paper.isStudentVisible = true;
    world.paper.isPublished = false;
    await expect(
      world.service.startOrResumeAttempt({
        actorUserId: 'stu-1',
        actorTargetClass: 6,
        paperIdentifier: 'mock-paper-1',
      })
    ).rejects.toBeInstanceOf(PaperNotFoundError);
  });

  it('requires expectedAttemptId for resume, rejects mismatches without mutating unrelated active attempts, and handles post-lock DB expiry', async () => {
    const world = createStartRaceWorld('2026-12-13T12:00:00.000Z');
    const active = await world.service.startOrResumeAttempt({
      actorUserId: 'stu-1',
      actorTargetClass: 6,
      paperIdentifier: 'mock-paper-1',
      intent: 'start',
    });

    await expect(
      world.service.startOrResumeAttempt({
        actorUserId: 'stu-1',
        actorTargetClass: 6,
        paperIdentifier: 'mock-paper-1',
        intent: 'resume',
      })
    ).rejects.toBeInstanceOf(InvalidSubmissionInputError);

    await expect(
      world.service.startOrResumeAttempt({
        actorUserId: 'stu-1',
        actorTargetClass: 6,
        paperIdentifier: 'mock-paper-1',
        intent: 'resume',
        expectedAttemptId: 'stale-other-attempt-id',
      })
    ).rejects.toBeInstanceOf(AttemptExpiredError);

    expect(world.attempts.get(active.attemptId)?.status).toBe('IN_PROGRESS');
    expect(world.attempts.size).toBe(1);

    // Simulated post-lock DB expiry during lock wait: resume rejects 422 and finalizes; start finalizes & opens fresh attempt
    world.setNow('2026-12-13T14:30:05.000Z');
    world.triggerNextTxExpiry();
    await expect(
      world.service.startOrResumeAttempt({
        actorUserId: 'stu-1',
        actorTargetClass: 6,
        paperIdentifier: 'mock-paper-1',
        intent: 'resume',
        expectedAttemptId: active.attemptId,
      })
    ).rejects.toBeInstanceOf(AttemptExpiredError);
    expect(world.attempts.get(active.attemptId)?.status).toBe('EVALUATED');
    expect(world.attempts.size).toBe(1);

    const active2 = await world.service.startOrResumeAttempt({
      actorUserId: 'stu-1',
      actorTargetClass: 6,
      paperIdentifier: 'mock-paper-1',
      intent: 'start',
    });
    expect(active2.attemptId).not.toBe(active.attemptId);

    world.setNow('2026-12-13T17:10:00.000Z');
    world.triggerNextTxExpiry();
    const active3 = await world.service.startOrResumeAttempt({
      actorUserId: 'stu-1',
      actorTargetClass: 6,
      paperIdentifier: 'mock-paper-1',
      intent: 'start',
    });
    expect(world.attempts.get(active2.attemptId)?.status).toBe('EVALUATED');
    expect(active3.resumed).toBe(false);
    expect(active3.attemptId).not.toBe(active2.attemptId);
  });
});
