import { describe, expect, it, vi } from 'vitest';
vi.mock('server-only', () => ({}));
import {
  AttemptAlreadyEvaluatedError,
  AttemptSubmissionService,
  IdempotencyConflictError,
  PaperNotFoundError,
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
import { assertNoAnswerKeyLeak } from '@/src/application/dto/serverAssertions';
import type { AttemptEvaluation, AttemptEvaluationItem, Json } from '@/types/database';

function createFixturePaper(): StoredPaperRecord {
  return {
    id: 'b0000000-0000-0000-0000-000000000001',
    examId: 'a0000000-0000-0000-0000-000000000001',
    examSlug: 'aissee',
    title: 'AISSEE 2024 Official Model Paper - Class 6',
    durationMinutes: 25,
    totalMarks: 12,
    isPublished: true,
  };
}

function createFixtureQuestions(): StoredQuestionWithAnswerKey[] {
  return [
    {
      id: 'd0000000-0000-0000-0000-000000000001',
      paperId: 'b0000000-0000-0000-0000-000000000001',
      questionNumber: 1,
      section: 'Mathematics',
      questionText: 'Fraction question',
      options: { A: '7/8', B: '9/8', C: '5/4', D: '3/8' },
      answerKeyId: 'k-1',
      answerKeyRevision: 1,
      correctOption: 'A',
      marks: 3,
      negativeMarks: 0,
      explanation: '5/8 + 6/8 - 4/8 = 7/8',
    },
    {
      id: 'd0000000-0000-0000-0000-000000000002',
      paperId: 'b0000000-0000-0000-0000-000000000001',
      questionNumber: 2,
      section: 'Intelligence',
      questionText: 'Exponent question',
      options: { A: '84', B: '94', C: '114', D: '74' },
      answerKeyId: 'k-2',
      answerKeyRevision: 2,
      correctOption: 'B',
      marks: 3,
      negativeMarks: 1,
      explanation: '16 * 9 - 25 * 2 = 94',
    },
  ];
}

function makeInMemoryRepo(
  initialAttempts: StoredAttemptRecord[] = [],
  nowClock: () => Date = () => new Date('2026-12-11T10:00:00.000Z')
) {
  const paper = createFixturePaper();
  const questions = createFixtureQuestions();
  const attempts = new Map<string, StoredAttemptRecord>(
    initialAttempts.map((a) => [a.id, { ...a }])
  );
  const evaluations = new Map<string, AttemptEvaluation & { items: AttemptEvaluationItem[] }>();
  let saveSubmitCalls = 0;
  let saveEvalCalls = 0;
  let failNextEvalItemInsert = false;

  const repo: AttemptSubmissionRepository = {
    async findPublishedPaperByIdentifier(identifier) {
      if (identifier === paper.id || identifier === paper.examSlug) {
        return paper;
      }
      return null;
    },
    async findAttemptById(attemptId) {
      return attempts.get(attemptId) ?? null;
    },
    async findActiveAttemptForUserPaper(userId, paperId) {
      for (const a of attempts.values()) {
        if (
          a.userId === userId &&
          a.paperId === paperId &&
          (a.status === 'CREATED' || a.status === 'IN_PROGRESS')
        ) {
          return a;
        }
      }
      return null;
    },
    async findAttemptByUserIdempotencyKey(userId, idempotencyKey) {
      for (const a of attempts.values()) {
        if (a.userId === userId && a.submitIdempotencyKey === idempotencyKey) {
          return a;
        }
      }
      return null;
    },
    async startOrResumeAttemptTx(input) {
      for (const a of attempts.values()) {
        if (
          a.userId === input.userId &&
          a.paperId === input.paperId &&
          a.status === 'IN_PROGRESS'
        ) {
          return { resumed: true, attempt: a };
        }
      }
      const nowDate = nowClock();
      const nowIso = nowDate.toISOString();
      const expiresAtIso = new Date(
        nowDate.getTime() + input.durationMinutes * 60_000
      ).toISOString();
      const created: StoredAttemptRecord = {
        id: input.attemptId,
        userId: input.userId,
        paperId: input.paperId,
        durationMinutes: input.durationMinutes,
        status: 'IN_PROGRESS',
        createdAt: nowIso,
        startedAt: nowIso,
        expiresAt: expiresAtIso,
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
        maxScore: paper.totalMarks,
        isSubmitted: false,
        completedAt: null,
      };
      attempts.set(created.id, created);
      return { resumed: false, attempt: created };
    },
    async syncAttemptResponsesTx(input) {
      const nowIso = nowClock().toISOString();
      const current = attempts.get(input.attemptId);
      if (!current) throw new Error('Attempt missing');
      if (current.userId !== input.actorUserId) {
        throw new AttemptOwnershipError('Owner mismatch');
      }
      if (current.status !== 'IN_PROGRESS') {
        throw new AttemptAlreadyEvaluatedError('Not in progress');
      }
      if (current.expiresAt && Date.parse(nowIso) >= Date.parse(current.expiresAt)) {
        throw new AttemptExpiredError('Attempt expired');
      }
      if (!current.activeSessionToken || current.activeSessionToken !== input.sessionToken) {
        throw new SessionConflictError('Session mismatch');
      }
      if (input.expectedSyncVersion !== current.lastSyncVersion) {
        throw new SyncVersionConflictError('Stale sync version');
      }
      const updated: StoredAttemptRecord = {
        ...current,
        responses: { ...input.responses },
        paletteStatus: { ...input.paletteStatus },
        lastSyncVersion: current.lastSyncVersion + 1,
      };
      attempts.set(updated.id, updated);
      return {
        attemptId: updated.id,
        lastSyncVersion: updated.lastSyncVersion,
        syncedAt: nowIso,
        expiresAt: updated.expiresAt!,
      };
    },
    async listPaperQuestionsWithCurrentAnswerKeys(paperId) {
      return paperId === paper.id ? questions : [];
    },
    async finalizeAttemptSubmissionAndEvaluationTx(input) {
      const dbNowIso = nowClock().toISOString();
      saveSubmitCalls += 1;
      const current = attempts.get(input.attemptId);
      if (!current) {
        throw new Error('Attempt missing');
      }
      if (current.userId !== input.actorUserId) {
        throw new AttemptOwnershipError('Owner mismatch');
      }
      if (current.status === 'EVALUATED') {
        if (current.submitIdempotencyKey !== input.idempotencyKey) {
          throw new AttemptAlreadyEvaluatedError('Already evaluated');
        }
        if (current.submitRequestHash !== input.requestHash) {
          throw new IdempotencyConflictError('Hash mismatch');
        }
        return { outcome: 'REPLAY_EVALUATED', attempt: current };
      }
      if (current.expiresAt) {
        const dbNowMs = Date.parse(dbNowIso);
        const expiresMs = Date.parse(current.expiresAt);
        if (input.submissionReason === 'USER_SUBMITTED' && dbNowMs >= expiresMs) {
          throw new AttemptExpiredError('DB deadline expired');
        }
        if (input.submissionReason === 'TIME_EXPIRED' && dbNowMs < expiresMs) {
          throw new AttemptExpiredError('Cannot expire before deadline');
        }
      }
      if (input.submissionReason === 'USER_SUBMITTED') {
        if (!current.activeSessionToken || current.activeSessionToken !== input.sessionToken) {
          throw new SessionConflictError('Session mismatch');
        }
      }
      if (failNextEvalItemInsert) {
        failNextEvalItemInsert = false;
        throw new Error('Simulated evaluation-item insert FK failure');
      }
      saveEvalCalls += 1;
      const effectiveResponses =
        input.submissionReason === 'TIME_EXPIRED' ? current.responses : input.responses;
      const effectivePalette =
        input.submissionReason === 'TIME_EXPIRED' ? current.paletteStatus : input.paletteStatus;
      const evalId = `eval-${input.attemptId}-rev1`;
      evaluations.set(input.attemptId, {
        id: evalId,
        attempt_id: input.attemptId,
        evaluation_revision: 1,
        is_current: true,
        supersedes_evaluation_id: null,
        evaluation_reason: 'INITIAL_SUBMISSION',
        scoring_algorithm_version: 'assessment-v1',
        total_score: input.result.totalScore,
        raw_score: input.result.rawScore,
        max_score: input.result.maxScore,
        percentage: input.result.percentage,
        accuracy: input.result.accuracy,
        correct_count: input.result.correctCount,
        incorrect_count: input.result.incorrectCount,
        unanswered_count: input.result.unansweredCount,
        section_breakdown: input.result.sectionSummaries as unknown as Json,
        triggered_by: input.actorUserId,
        evaluated_at: dbNowIso,
        items: input.evaluationItems.map((item, idx) => ({
          id: `item-${idx}`,
          evaluation_id: evalId,
          question_id: item.questionId,
          answer_key_id: item.answerKeyId,
          answer_key_revision: item.answerKeyRevision,
          selected_option: item.selectedOption,
          status: item.status,
          is_correct: item.isCorrect,
          marks_awarded: item.marksAwarded,
          max_marks: item.maxMarks,
          created_at: dbNowIso,
        })),
      });

      const finalized: StoredAttemptRecord = {
        ...current,
        status: 'EVALUATED',
        submittedAt: dbNowIso,
        submissionReason: input.submissionReason,
        submitIdempotencyKey: input.idempotencyKey,
        submitRequestHash: input.requestHash,
        responses: { ...effectiveResponses },
        paletteStatus: { ...effectivePalette },
        isSubmitted: true,
        completedAt: dbNowIso,
        score: input.result.totalScore,
        maxScore: input.result.maxScore,
        evaluatedAt: dbNowIso,
      };
      attempts.set(finalized.id, finalized);
      return { outcome: 'EVALUATED', attempt: finalized };
    },
    async getCurrentEvaluationReview(attemptId) {
      const evalRecord = evaluations.get(attemptId);
      const attempt = attempts.get(attemptId);
      if (!evalRecord || !attempt) return null;
      return {
        attemptId,
        paperId: attempt.paperId,
        score: evalRecord.total_score,
        maxScore: evalRecord.max_score,
        percentage: evalRecord.percentage,
        correctCount: evalRecord.correct_count ?? 0,
        incorrectCount: evalRecord.incorrect_count ?? 0,
        unansweredCount: evalRecord.unanswered_count ?? 0,
        timeTakenSeconds: 120,
        answerKey: evalRecord.items.map((item) => {
          const q = questions.find((x) => x.id === item.question_id)!;
          return {
            questionId: q.id,
            questionNumber: q.questionNumber,
            section: q.section,
            questionText: q.questionText,
            userOption: item.selected_option,
            correctOption: q.correctOption,
            isCorrect: item.is_correct,
            marks: item.marks_awarded,
            explanation: q.explanation,
          };
        }),
      };
    },
  };

  return {
    repo,
    attempts,
    evaluations,
    setFailNextEvalItemInsert: (val: boolean) => {
      failNextEvalItemInsert = val;
    },
    getCounts: () => ({ saveSubmitCalls, saveEvalCalls }),
  };
}

describe('AttemptSubmissionService (PR #6)', () => {
  it('starts a server-timed IN_PROGRESS attempt and resumes existing unexpired attempt', async () => {
    let clock = new Date('2026-12-11T10:00:00.000Z');
    const { repo } = makeInMemoryRepo();
    const service = new AttemptSubmissionService(repo, {
      now: () => clock,
      generateId: (() => {
        let idx = 0;
        return () => `generated-${++idx}`;
      })(),
    });

    const started = await service.startOrResumeAttempt({
      actorUserId: 'user-1',
      paperIdentifier: 'aissee',
    });

    expect(started.status).toBe('IN_PROGRESS');
    expect(started.paperId).toBe('b0000000-0000-0000-0000-000000000001');
    expect(started.startedAt).toBe('2026-12-11T10:00:00.000Z');
    expect(started.expiresAt).toBe('2026-12-11T10:25:00.000Z');
    expect(started.activeSessionToken).toBeTruthy();

    clock = new Date('2026-12-11T10:05:00.000Z');
    const resumed = await service.startOrResumeAttempt({
      actorUserId: 'user-1',
      paperIdentifier: 'b0000000-0000-0000-0000-000000000001',
    });

    expect(resumed.attemptId).toBe(started.attemptId);
    expect(resumed.expiresAt).toBe('2026-12-11T10:25:00.000Z');
    expect(resumed.resumed).toBe(true);
  });

  it('rejects unknown or unpublished paper identifiers on startOrResumeAttempt', async () => {
    const { repo } = makeInMemoryRepo();
    const service = new AttemptSubmissionService(repo, {
      now: () => new Date('2026-12-11T10:00:00.000Z'),
    });

    await expect(
      service.startOrResumeAttempt({
        actorUserId: 'user-1',
        paperIdentifier: 'missing-paper',
      })
    ).rejects.toThrow(PaperNotFoundError);
  });

  it('rejects submission from non-owner before reading answer keys or mutating state', async () => {
    const activeAttempt: StoredAttemptRecord = {
      id: 'att-1',
      userId: 'user-owner',
      paperId: 'b0000000-0000-0000-0000-000000000001',
      durationMinutes: 25,
      status: 'IN_PROGRESS',
      createdAt: '2026-12-11T10:00:00.000Z',
      startedAt: '2026-12-11T10:00:00.000Z',
      expiresAt: '2026-12-11T10:25:00.000Z',
      submittedAt: null,
      evaluatedAt: null,
      submissionReason: null,
      activeSessionToken: 'tok-1',
      submitIdempotencyKey: null,
      submitRequestHash: null,
      responses: {},
      paletteStatus: {},
      lastSyncVersion: 0,
      score: 0,
      maxScore: 0,
      isSubmitted: false,
      completedAt: null,
    };

    const { repo, getCounts } = makeInMemoryRepo([activeAttempt]);
    const listKeysSpy = vi.spyOn(repo, 'listPaperQuestionsWithCurrentAnswerKeys');
    const service = new AttemptSubmissionService(repo, {
      now: () => new Date('2026-12-11T10:10:00.000Z'),
    });

    await expect(
      service.submitAndEvaluateAttempt({
        attemptId: 'att-1',
        actorUserId: 'attacker-user',
        sessionToken: 'tok-1',
        idempotencyKey: 'idem-1',
        responses: { 'd0000000-0000-0000-0000-000000000001': 'A' },
      })
    ).rejects.toThrow(AttemptOwnershipError);

    expect(listKeysSpy).not.toHaveBeenCalled();
    expect(getCounts().saveSubmitCalls).toBe(0);
  });

  it('rejects stale activeSessionToken with SessionConflictError before deadline', async () => {
    const activeAttempt: StoredAttemptRecord = {
      id: 'att-1',
      userId: 'user-1',
      paperId: 'b0000000-0000-0000-0000-000000000001',
      durationMinutes: 25,
      status: 'IN_PROGRESS',
      createdAt: '2026-12-11T10:00:00.000Z',
      startedAt: '2026-12-11T10:00:00.000Z',
      expiresAt: '2026-12-11T10:25:00.000Z',
      submittedAt: null,
      evaluatedAt: null,
      submissionReason: null,
      activeSessionToken: 'live-tab-token',
      submitIdempotencyKey: null,
      submitRequestHash: null,
      responses: {},
      paletteStatus: {},
      lastSyncVersion: 0,
      score: 0,
      maxScore: 0,
      isSubmitted: false,
      completedAt: null,
    };

    const { repo } = makeInMemoryRepo([activeAttempt]);
    const service = new AttemptSubmissionService(repo, {
      now: () => new Date('2026-12-11T10:10:00.000Z'),
    });

    await expect(
      service.submitAndEvaluateAttempt({
        attemptId: 'att-1',
        actorUserId: 'user-1',
        sessionToken: 'stale-tab-token',
        idempotencyKey: 'idem-1',
        responses: {},
      })
    ).rejects.toThrow(SessionConflictError);
  });

  it('evaluates USER_SUBMITTED before deadline using server elapsed time and writes revision items', async () => {
    const activeAttempt: StoredAttemptRecord = {
      id: 'att-1',
      userId: 'user-1',
      paperId: 'b0000000-0000-0000-0000-000000000001',
      durationMinutes: 25,
      status: 'IN_PROGRESS',
      createdAt: '2026-12-11T10:00:00.000Z',
      startedAt: '2026-12-11T10:00:00.000Z',
      expiresAt: '2026-12-11T10:25:00.000Z',
      submittedAt: null,
      evaluatedAt: null,
      submissionReason: null,
      activeSessionToken: 'tok-1',
      submitIdempotencyKey: null,
      submitRequestHash: null,
      responses: {},
      paletteStatus: {},
      lastSyncVersion: 0,
      score: 0,
      maxScore: 0,
      isSubmitted: false,
      completedAt: null,
    };

    const testClock = () => new Date('2026-12-11T10:03:00.000Z');
    const { repo, attempts, evaluations } = makeInMemoryRepo([activeAttempt], testClock);
    const service = new AttemptSubmissionService(repo, {
      now: testClock,
    });

    const review = await service.submitAndEvaluateAttempt({
      attemptId: 'att-1',
      actorUserId: 'user-1',
      sessionToken: 'tok-1',
      idempotencyKey: 'idem-1',
      responses: {
        'd0000000-0000-0000-0000-000000000001': 'A', // +3
        'd0000000-0000-0000-0000-000000000002': 'C', // -1 negative marks
      },
      paletteStatus: {
        'd0000000-0000-0000-0000-000000000001': 'answered',
        'd0000000-0000-0000-0000-000000000002': 'answered',
      },
    });

    expect(review.attemptId).toBe('att-1');
    expect(review.score).toBe(2);
    expect(review.maxScore).toBe(6);
    expect(review.correctCount).toBe(1);
    expect(review.incorrectCount).toBe(1);
    expect(review.unansweredCount).toBe(0);
    expect(review.timeTakenSeconds).toBe(180);

    const savedAttempt = attempts.get('att-1')!;
    expect(savedAttempt.status).toBe('EVALUATED');
    expect(savedAttempt.submissionReason).toBe('USER_SUBMITTED');

    const savedEval = evaluations.get('att-1')!;
    expect(savedEval.items[1].answer_key_id).toBe('k-2');
    expect(savedEval.items[1].answer_key_revision).toBe(2);
  });

  it('triggers TIME_EXPIRED at exact expiresAt boundary and uses last synced responses only', async () => {
    const activeAttempt: StoredAttemptRecord = {
      id: 'att-1',
      userId: 'user-1',
      paperId: 'b0000000-0000-0000-0000-000000000001',
      durationMinutes: 25,
      status: 'IN_PROGRESS',
      createdAt: '2026-12-11T10:00:00.000Z',
      startedAt: '2026-12-11T10:00:00.000Z',
      expiresAt: '2026-12-11T10:25:00.000Z',
      submittedAt: null,
      evaluatedAt: null,
      submissionReason: null,
      activeSessionToken: 'tok-1',
      submitIdempotencyKey: null,
      submitRequestHash: null,
      // Last server-synced response has only Q1 = A
      responses: { 'd0000000-0000-0000-0000-000000000001': 'A' },
      paletteStatus: {},
      lastSyncVersion: 1,
      score: 0,
      maxScore: 0,
      isSubmitted: false,
      completedAt: null,
    };

    // Exact deadline boundary (now === expiresAt): zero grace period
    const expiryClock = () => new Date('2026-12-11T10:25:00.000Z');
    const { repo, attempts } = makeInMemoryRepo([activeAttempt], expiryClock);
    const service = new AttemptSubmissionService(repo, {
      now: expiryClock,
    });

    const review = await service.submitAndEvaluateAttempt({
      attemptId: 'att-1',
      actorUserId: 'user-1',
      sessionToken: 'tok-1',
      idempotencyKey: 'idem-expired',
      // Late un-synced edits sent at/after deadline must be ignored
      responses: {
        'd0000000-0000-0000-0000-000000000001': 'A',
        'd0000000-0000-0000-0000-000000000002': 'B',
      },
    });

    expect(attempts.get('att-1')!.submissionReason).toBe('TIME_EXPIRED');
    expect(review.score).toBe(3);
    expect(review.correctCount).toBe(1);
    expect(review.unansweredCount).toBe(1);
    expect(review.timeTakenSeconds).toBe(1500);
  });

  it('enforces idempotent replay on matching request hash and rejects mismatched hash or reused keys', async () => {
    const activeAttempt: StoredAttemptRecord = {
      id: 'att-1',
      userId: 'user-1',
      paperId: 'b0000000-0000-0000-0000-000000000001',
      durationMinutes: 25,
      status: 'IN_PROGRESS',
      createdAt: '2026-12-11T10:00:00.000Z',
      startedAt: '2026-12-11T10:00:00.000Z',
      expiresAt: '2026-12-11T10:25:00.000Z',
      submittedAt: null,
      evaluatedAt: null,
      submissionReason: null,
      activeSessionToken: 'tok-1',
      submitIdempotencyKey: null,
      submitRequestHash: null,
      responses: {},
      paletteStatus: {},
      lastSyncVersion: 0,
      score: 0,
      maxScore: 0,
      isSubmitted: false,
      completedAt: null,
    };

    const { repo, getCounts } = makeInMemoryRepo([activeAttempt]);
    const service = new AttemptSubmissionService(repo, {
      now: () => new Date('2026-12-11T10:05:00.000Z'),
    });

    const first = await service.submitAndEvaluateAttempt({
      attemptId: 'att-1',
      actorUserId: 'user-1',
      sessionToken: 'tok-1',
      idempotencyKey: 'idem-same',
      responses: { 'd0000000-0000-0000-0000-000000000001': 'A' },
    });

    // Safe retry with identical key + payload returns stored evaluation without second write
    const replay = await service.submitAndEvaluateAttempt({
      attemptId: 'att-1',
      actorUserId: 'user-1',
      sessionToken: 'tok-1',
      idempotencyKey: 'idem-same',
      responses: { 'd0000000-0000-0000-0000-000000000001': 'A' },
    });

    expect(replay.score).toBe(first.score);
    expect(getCounts().saveEvalCalls).toBe(1);

    // Same key + different payload -> IdempotencyConflictError
    await expect(
      service.submitAndEvaluateAttempt({
        attemptId: 'att-1',
        actorUserId: 'user-1',
        sessionToken: 'tok-1',
        idempotencyKey: 'idem-same',
        responses: { 'd0000000-0000-0000-0000-000000000001': 'D' },
      })
    ).rejects.toThrow(IdempotencyConflictError);

    // Different key after already EVALUATED -> AttemptAlreadyEvaluatedError
    await expect(
      service.submitAndEvaluateAttempt({
        attemptId: 'att-1',
        actorUserId: 'user-1',
        sessionToken: 'tok-1',
        idempotencyKey: 'idem-different',
        responses: { 'd0000000-0000-0000-0000-000000000001': 'A' },
      })
    ).rejects.toThrow(AttemptAlreadyEvaluatedError);
  });

  it('pre-submission start response never leaks answer keys or explanations', async () => {
    const { repo } = makeInMemoryRepo();
    const service = new AttemptSubmissionService(repo, {
      now: () => new Date('2026-12-11T10:00:00.000Z'),
    });

    const started = await service.startOrResumeAttempt({
      actorUserId: 'user-1',
      paperIdentifier: 'aissee',
    });

    expect(() => assertNoAnswerKeyLeak(started)).not.toThrow();
  });

  it('explicitly rejects null/empty activeSessionToken on manual submission instead of bypassing validation', async () => {
    const nullTokenAttempt: StoredAttemptRecord = {
      id: 'att-null-token',
      userId: 'user-1',
      paperId: 'b0000000-0000-0000-0000-000000000001',
      durationMinutes: 25,
      status: 'IN_PROGRESS',
      createdAt: '2026-12-11T10:00:00.000Z',
      startedAt: '2026-12-11T10:00:00.000Z',
      expiresAt: '2026-12-11T10:25:00.000Z',
      submittedAt: null,
      evaluatedAt: null,
      submissionReason: null,
      activeSessionToken: null,
      submitIdempotencyKey: null,
      submitRequestHash: null,
      responses: {},
      paletteStatus: {},
      lastSyncVersion: 0,
      score: 0,
      maxScore: 0,
      isSubmitted: false,
      completedAt: null,
    };

    const { repo } = makeInMemoryRepo([nullTokenAttempt]);
    const service = new AttemptSubmissionService(repo, {
      now: () => new Date('2026-12-11T10:05:00.000Z'),
    });

    await expect(
      service.submitAndEvaluateAttempt({
        attemptId: 'att-null-token',
        actorUserId: 'user-1',
        sessionToken: '',
        idempotencyKey: 'idem-null',
        responses: {},
      })
    ).rejects.toThrow(SessionConflictError);
  });

  it('synchronizes responses with monotonic versions and rejects stale versions, bad sessions, non-owners, and late syncs', async () => {
    let clock = new Date('2026-12-11T10:00:00.000Z');
    const { repo, attempts } = makeInMemoryRepo([], () => clock);
    const service = new AttemptSubmissionService(repo, { now: () => clock });

    const started = await service.startOrResumeAttempt({
      actorUserId: 'user-1',
      paperIdentifier: 'aissee',
    });

    const sync1 = await service.syncAttemptResponses({
      attemptId: started.attemptId,
      actorUserId: 'user-1',
      sessionToken: started.activeSessionToken,
      expectedSyncVersion: 0,
      responses: { 'd0000000-0000-0000-0000-000000000001': 'A' },
      paletteStatus: { 'd0000000-0000-0000-0000-000000000001': 'answered' },
    });
    expect(sync1.lastSyncVersion).toBe(1);
    expect(attempts.get(started.attemptId)?.responses['d0000000-0000-0000-0000-000000000001']).toBe(
      'A'
    );

    await expect(
      service.syncAttemptResponses({
        attemptId: started.attemptId,
        actorUserId: 'user-1',
        sessionToken: started.activeSessionToken,
        expectedSyncVersion: 0,
        responses: { 'd0000000-0000-0000-0000-000000000001': 'B' },
      })
    ).rejects.toThrow(SyncVersionConflictError);

    await expect(
      service.syncAttemptResponses({
        attemptId: started.attemptId,
        actorUserId: 'user-1',
        sessionToken: 'wrong-token',
        expectedSyncVersion: 1,
        responses: {},
      })
    ).rejects.toThrow(SessionConflictError);

    await expect(
      service.syncAttemptResponses({
        attemptId: started.attemptId,
        actorUserId: 'other-user',
        sessionToken: started.activeSessionToken,
        expectedSyncVersion: 1,
        responses: {},
      })
    ).rejects.toThrow(AttemptOwnershipError);

    clock = new Date(started.expiresAt);
    await expect(
      service.syncAttemptResponses({
        attemptId: started.attemptId,
        actorUserId: 'user-1',
        sessionToken: started.activeSessionToken,
        expectedSyncVersion: 1,
        responses: { 'd0000000-0000-0000-0000-000000000002': 'B' },
      })
    ).rejects.toThrow(AttemptExpiredError);
  });

  it('handles concurrent start requests cleanly with single active attempt and concurrent submit atomically', async () => {
    const { repo, attempts, evaluations, getCounts } = makeInMemoryRepo();
    const service = new AttemptSubmissionService(repo, {
      now: () => new Date('2026-12-11T10:00:00.000Z'),
    });

    const [startA, startB] = await Promise.all([
      service.startOrResumeAttempt({ actorUserId: 'user-1', paperIdentifier: 'aissee' }),
      service.startOrResumeAttempt({ actorUserId: 'user-1', paperIdentifier: 'aissee' }),
    ]);

    expect(startA.attemptId).toBe(startB.attemptId);
    expect(attempts.size).toBe(1);

    const [subA, subB] = await Promise.all([
      service.submitAndEvaluateAttempt({
        attemptId: startA.attemptId,
        actorUserId: 'user-1',
        sessionToken: startA.activeSessionToken,
        idempotencyKey: 'concurrent-key',
        responses: { 'd0000000-0000-0000-0000-000000000001': 'A' },
      }),
      service.submitAndEvaluateAttempt({
        attemptId: startA.attemptId,
        actorUserId: 'user-1',
        sessionToken: startA.activeSessionToken,
        idempotencyKey: 'concurrent-key',
        responses: { 'd0000000-0000-0000-0000-000000000001': 'A' },
      }),
    ]);

    expect(subA.score).toBe(3);
    expect(subB.score).toBe(3);
    expect(evaluations.size).toBe(1);
    expect(getCounts().saveEvalCalls).toBe(1);
  });

  it('preserves IN_PROGRESS state and zero evaluations when transactional evaluation-item persistence fails', async () => {
    const { repo, attempts, evaluations, setFailNextEvalItemInsert } = makeInMemoryRepo();
    const service = new AttemptSubmissionService(repo, {
      now: () => new Date('2026-12-11T10:00:00.000Z'),
    });

    const started = await service.startOrResumeAttempt({
      actorUserId: 'user-1',
      paperIdentifier: 'aissee',
    });

    setFailNextEvalItemInsert(true);
    await expect(
      service.submitAndEvaluateAttempt({
        attemptId: started.attemptId,
        actorUserId: 'user-1',
        sessionToken: started.activeSessionToken,
        idempotencyKey: 'rollback-key',
        responses: { 'd0000000-0000-0000-0000-000000000001': 'A' },
      })
    ).rejects.toThrow(/Simulated evaluation-item/i);

    expect(attempts.get(started.attemptId)?.status).toBe('IN_PROGRESS');
    expect(evaluations.size).toBe(0);
  });

  it('produces exactly one evaluation when two tabs submit simultaneously with distinct idempotency keys and replays existing evaluation on same-key retry', async () => {
    const { repo, evaluations, getCounts } = makeInMemoryRepo();
    const service = new AttemptSubmissionService(repo, {
      now: () => new Date('2026-12-11T10:05:00.000Z'),
    });

    const started = await service.startOrResumeAttempt({
      actorUserId: 'user-1',
      paperIdentifier: 'aissee',
    });

    const payload = {
      attemptId: started.attemptId,
      actorUserId: 'user-1',
      sessionToken: started.activeSessionToken,
      responses: { 'd0000000-0000-0000-0000-000000000001': 'A' },
    };

    const settled = await Promise.allSettled([
      service.submitAndEvaluateAttempt({ ...payload, idempotencyKey: 'tab-1-key' }),
      service.submitAndEvaluateAttempt({ ...payload, idempotencyKey: 'tab-2-key' }),
    ]);

    const fulfilled = settled.filter((r) => r.status === 'fulfilled');
    const rejected = settled.filter((r) => r.status === 'rejected');

    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0].reason).toBeInstanceOf(AttemptAlreadyEvaluatedError);
    expect(evaluations.size).toBe(1);
    expect(getCounts().saveEvalCalls).toBe(1);

    // Timeout recovery: winning tab retries with its same idempotencyKey and gets the exact same evaluation
    const winningKey =
      settled[0].status === 'fulfilled' ? 'tab-1-key' : 'tab-2-key';
    const replayed = await service.submitAndEvaluateAttempt({
      ...payload,
      idempotencyKey: winningKey,
    });
    expect(replayed.attemptId).toBe(started.attemptId);
    expect(replayed.score).toBe(3);
    expect(evaluations.size).toBe(1);
    expect(getCounts().saveEvalCalls).toBe(1);
  });
});
