import { createHash, randomUUID } from 'node:crypto';
import {
  scoreAssessment,
  type AssessmentQuestion,
  type AssessmentResult,
  type QuestionAnswerKey as DomainAnswerKey,
  type StudentResponse,
} from '@/src/domain/assessment';
import {
  AttemptOwnershipError,
  SessionConflictError,
  createAttempt,
  markAttemptEvaluated,
  startAttempt,
  submitAttemptManually,
  submitAttemptOnExpiry,
  type AttemptState,
  type AttemptStatus,
  type SubmissionReason,
} from '@/src/domain/attempts';
import type {
  EvaluatedAttemptReview,
  EvaluatedQuestionReview,
} from '@/src/application/dto/exam';

export class PaperNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PaperNotFoundError';
  }
}

export class AttemptNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AttemptNotFoundError';
  }
}

export class IdempotencyConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'IdempotencyConflictError';
  }
}

export class SyncVersionConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SyncVersionConflictError';
  }
}

export class AttemptAlreadyEvaluatedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AttemptAlreadyEvaluatedError';
  }
}

export class InvalidSubmissionInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidSubmissionInputError';
  }
}

export interface StoredPaperRecord {
  id: string;
  examId: string;
  examSlug: string | null;
  title: string;
  durationMinutes: number;
  totalMarks: number;
  isPublished: boolean;
}

export interface StoredAttemptRecord {
  id: string;
  userId: string | null;
  paperId: string;
  durationMinutes: number;
  status: AttemptStatus;
  createdAt: string;
  startedAt: string | null;
  expiresAt: string | null;
  submittedAt: string | null;
  evaluatedAt: string | null;
  submissionReason: SubmissionReason | null;
  activeSessionToken: string | null;
  submitIdempotencyKey: string | null;
  submitRequestHash: string | null;
  responses: Record<string, string>;
  paletteStatus: Record<string, string>;
  lastSyncVersion: number;
  score: number;
  maxScore: number;
  isSubmitted: boolean;
  completedAt: string | null;
}

export interface StoredQuestionWithAnswerKey {
  id: string;
  paperId: string;
  questionNumber: number;
  section: string;
  questionText: string;
  options: Record<string, string>;
  answerKeyId: string;
  answerKeyRevision: number;
  correctOption: string;
  marks: number;
  negativeMarks: number;
  explanation: string | null;
}

export interface EvaluationItemPersistenceInput {
  questionId: string;
  answerKeyId: string;
  answerKeyRevision: number;
  selectedOption: string | null;
  status: 'correct' | 'incorrect' | 'unanswered';
  isCorrect: boolean;
  marksAwarded: number;
  maxMarks: number;
}

export interface StartOrResumeAttemptTxInput {
  userId: string;
  paperId: string;
  paperIdentifier: string;
  attemptId: string;
  activeSessionToken: string;
  durationMinutes: number;
  createdAt: string;
  startedAt: string;
  expiresAt: string;
}

export interface SyncAttemptResponsesTxInput {
  attemptId: string;
  actorUserId: string;
  sessionToken: string;
  expectedSyncVersion: number;
  responses: Record<string, string>;
  paletteStatus: Record<string, string>;
  nowIso: string;
}

export interface SyncResponsesResult {
  attemptId: string;
  lastSyncVersion: number;
  syncedAt: string;
  expiresAt: string;
}

export interface FinalizeAttemptEvaluationTxInput {
  attemptId: string;
  actorUserId: string;
  sessionToken?: string;
  idempotencyKey: string;
  requestHash: string;
  submittedAt: string;
  submissionReason: SubmissionReason;
  responses: Record<string, string>;
  paletteStatus: Record<string, string>;
  evaluatedAt: string;
  result: AssessmentResult;
  evaluationItems: EvaluationItemPersistenceInput[];
}

export interface FinalizeAttemptEvaluationTxResult {
  outcome: 'EVALUATED' | 'REPLAY_EVALUATED';
  attempt: StoredAttemptRecord;
}

export interface AttemptSubmissionRepository {
  findPublishedPaperByIdentifier(identifier: string): Promise<StoredPaperRecord | null>;
  findAttemptById(attemptId: string): Promise<StoredAttemptRecord | null>;
  findActiveAttemptForUserPaper(
    userId: string,
    paperId: string
  ): Promise<StoredAttemptRecord | null>;
  findAttemptByUserIdempotencyKey(
    userId: string,
    idempotencyKey: string
  ): Promise<StoredAttemptRecord | null>;
  startOrResumeAttemptTx(
    input: StartOrResumeAttemptTxInput
  ): Promise<{ resumed: boolean; attempt: StoredAttemptRecord }>;
  syncAttemptResponsesTx(input: SyncAttemptResponsesTxInput): Promise<SyncResponsesResult>;
  listPaperQuestionsWithCurrentAnswerKeys(
    paperId: string
  ): Promise<StoredQuestionWithAnswerKey[]>;
  finalizeAttemptSubmissionAndEvaluationTx(
    input: FinalizeAttemptEvaluationTxInput
  ): Promise<FinalizeAttemptEvaluationTxResult>;
  getCurrentEvaluationReview(attemptId: string): Promise<EvaluatedAttemptReview | null>;
}

export interface AttemptSubmissionDependencies {
  now?: () => Date;
  generateId?: () => string;
}

export interface StartOrResumeAttemptInput {
  actorUserId: string;
  paperIdentifier: string;
}

export interface StartedAttemptResponse {
  attemptId: string;
  paperId: string;
  status: AttemptStatus;
  startedAt: string;
  expiresAt: string;
  durationMinutes: number;
  activeSessionToken: string;
  responses: Record<string, string>;
  paletteStatus: Record<string, string>;
  lastSyncVersion: number;
  resumed: boolean;
}

export interface SyncAttemptResponsesInput {
  attemptId: string;
  actorUserId: string;
  sessionToken: string;
  expectedSyncVersion: number;
  responses: Record<string, string>;
  paletteStatus?: Record<string, string>;
}

export interface SubmitAndEvaluateAttemptInput {
  attemptId?: string;
  paperIdentifier?: string;
  actorUserId: string;
  idempotencyKey: string;
  sessionToken?: string;
  responses?: Record<string, string>;
  paletteStatus?: Record<string, string>;
}

function sortRecordKeys(record: Record<string, string> | undefined): Record<string, string> {
  if (!record || typeof record !== 'object' || Array.isArray(record)) {
    return {};
  }
  const sorted: Record<string, string> = {};
  for (const key of Object.keys(record).sort()) {
    const val = record[key];
    if (typeof val === 'string') {
      sorted[key] = val;
    }
  }
  return sorted;
}

export function computeCanonicalSubmitRequestHash(input: {
  attemptId: string;
  paperId: string;
  responses?: Record<string, string>;
  paletteStatus?: Record<string, string>;
}): string {
  const canonicalPayload = JSON.stringify({
    attemptId: input.attemptId,
    paperId: input.paperId,
    responses: sortRecordKeys(input.responses),
    paletteStatus: sortRecordKeys(input.paletteStatus),
  });
  return createHash('sha256').update(canonicalPayload).digest('hex');
}

function toDomainAttemptState(record: StoredAttemptRecord): AttemptState {
  if (!record.userId) {
    throw new AttemptOwnershipError('Attempt lacks an authenticated owner.');
  }
  return {
    id: record.id,
    userId: record.userId,
    paperVersionId: record.paperId,
    status: record.status,
    durationMinutes: record.durationMinutes,
    createdAt: record.createdAt,
    startedAt: record.startedAt,
    expiresAt: record.expiresAt,
    submittedAt: record.submittedAt,
    evaluatedAt: record.evaluatedAt,
    submissionReason: record.submissionReason,
    activeSessionToken: record.activeSessionToken,
  };
}

function computeServerTimeTakenSeconds(
  startedAt: string | null,
  submittedAt: string | null
): number {
  if (!startedAt || !submittedAt) return 0;
  const startMs = Date.parse(startedAt);
  const endMs = Date.parse(submittedAt);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) return 0;
  return Math.max(0, Math.floor((endMs - startMs) / 1000));
}

export class AttemptSubmissionService {
  private readonly now: () => Date;
  private readonly generateId: () => string;

  constructor(
    private readonly repo: AttemptSubmissionRepository,
    deps: AttemptSubmissionDependencies = {}
  ) {
    this.now = deps.now ?? (() => new Date());
    this.generateId = deps.generateId ?? (() => randomUUID());
  }

  async startOrResumeAttempt(
    input: StartOrResumeAttemptInput
  ): Promise<StartedAttemptResponse> {
    const actorUserId = input.actorUserId?.trim();
    const paperIdentifier = input.paperIdentifier?.trim();
    if (!actorUserId || !paperIdentifier) {
      throw new InvalidSubmissionInputError(
        'actorUserId and paperIdentifier are required.'
      );
    }

    const paper = await this.repo.findPublishedPaperByIdentifier(paperIdentifier);
    if (!paper || !paper.isPublished) {
      throw new PaperNotFoundError(`Published paper "${paperIdentifier}" was not found.`);
    }

    const currentNow = this.now();
    const existing = await this.repo.findActiveAttemptForUserPaper(actorUserId, paper.id);

    if (existing) {
      if (existing.userId !== actorUserId) {
        throw new AttemptOwnershipError('Attempt does not belong to the authenticated user.');
      }

      if (existing.status === 'IN_PROGRESS' && existing.expiresAt) {
        const isExpired = currentNow.getTime() >= Date.parse(existing.expiresAt);
        if (isExpired) {
          await this.submitAndEvaluateAttempt({
            attemptId: existing.id,
            actorUserId,
            sessionToken: existing.activeSessionToken ?? undefined,
            idempotencyKey: `auto-expiry-${existing.id}`,
            responses: existing.responses,
            paletteStatus: existing.paletteStatus,
          });
        }
      }
    }

    const attemptId = this.generateId();
    const sessionToken = this.generateId();
    const created = createAttempt({
      attemptId,
      userId: actorUserId,
      paperVersionId: paper.id,
      durationMinutes: paper.durationMinutes,
      createdAt: currentNow,
    });
    const started = startAttempt({
      attempt: created,
      actorUserId,
      activeSessionToken: sessionToken,
      startedAt: currentNow,
    });

    const txResult = await this.repo.startOrResumeAttemptTx({
      userId: actorUserId,
      paperId: paper.id,
      paperIdentifier,
      attemptId: started.attempt.id,
      activeSessionToken: started.attempt.activeSessionToken!,
      durationMinutes: paper.durationMinutes,
      createdAt: started.attempt.createdAt,
      startedAt: started.attempt.startedAt!,
      expiresAt: started.attempt.expiresAt!,
    });

    return {
      attemptId: txResult.attempt.id,
      paperId: txResult.attempt.paperId,
      status: txResult.attempt.status,
      startedAt: txResult.attempt.startedAt!,
      expiresAt: txResult.attempt.expiresAt!,
      durationMinutes: txResult.attempt.durationMinutes,
      activeSessionToken: txResult.attempt.activeSessionToken!,
      responses: txResult.attempt.responses,
      paletteStatus: txResult.attempt.paletteStatus,
      lastSyncVersion: txResult.attempt.lastSyncVersion,
      resumed: txResult.resumed,
    };
  }

  async syncAttemptResponses(
    input: SyncAttemptResponsesInput
  ): Promise<SyncResponsesResult> {
    const attemptId = input.attemptId?.trim();
    const actorUserId = input.actorUserId?.trim();
    const sessionToken = input.sessionToken?.trim();

    if (!attemptId || !actorUserId) {
      throw new InvalidSubmissionInputError('attemptId and actorUserId are required.');
    }
    if (!sessionToken) {
      throw new InvalidSubmissionInputError('sessionToken is required for response sync.');
    }
    if (
      typeof input.expectedSyncVersion !== 'number' ||
      !Number.isInteger(input.expectedSyncVersion) ||
      input.expectedSyncVersion < 0
    ) {
      throw new InvalidSubmissionInputError(
        'expectedSyncVersion must be a non-negative integer.'
      );
    }

    const currentNow = this.now();
    return this.repo.syncAttemptResponsesTx({
      attemptId,
      actorUserId,
      sessionToken,
      expectedSyncVersion: input.expectedSyncVersion,
      responses: sortRecordKeys(input.responses),
      paletteStatus: sortRecordKeys(input.paletteStatus),
      nowIso: currentNow.toISOString(),
    });
  }

  async submitAndEvaluateAttempt(
    input: SubmitAndEvaluateAttemptInput
  ): Promise<EvaluatedAttemptReview> {
    const actorUserId = input.actorUserId?.trim();
    const idempotencyKey = input.idempotencyKey?.trim();
    if (!actorUserId) {
      throw new InvalidSubmissionInputError('Authenticated actorUserId is required.');
    }
    if (!idempotencyKey) {
      throw new InvalidSubmissionInputError('idempotencyKey is required.');
    }

    let attempt: StoredAttemptRecord | null = null;
    if (input.attemptId?.trim()) {
      attempt = await this.repo.findAttemptById(input.attemptId.trim());
    } else if (input.paperIdentifier?.trim()) {
      const paper = await this.repo.findPublishedPaperByIdentifier(
        input.paperIdentifier.trim()
      );
      if (!paper || !paper.isPublished) {
        throw new PaperNotFoundError(
          `Published paper "${input.paperIdentifier}" was not found.`
        );
      }

      const byIdem = await this.repo.findAttemptByUserIdempotencyKey(
        actorUserId,
        idempotencyKey
      );
      if (byIdem && byIdem.paperId === paper.id) {
        attempt = byIdem;
      } else {
        attempt = await this.repo.findActiveAttemptForUserPaper(actorUserId, paper.id);
      }
    }

    if (!attempt) {
      throw new AttemptNotFoundError('Active or matching exam attempt was not found.');
    }

    // Mandatory ownership check before accessing answer keys or replaying evaluation results.
    if (!attempt.userId || attempt.userId !== actorUserId) {
      throw new AttemptOwnershipError('You do not own this exam attempt.');
    }

    // Prevent reusing a previously used idempotency key on a different attempt.
    const conflictingKeyAttempt = await this.repo.findAttemptByUserIdempotencyKey(
      actorUserId,
      idempotencyKey
    );
    if (conflictingKeyAttempt && conflictingKeyAttempt.id !== attempt.id) {
      throw new IdempotencyConflictError(
        'Idempotency key has already been used for a different exam attempt.'
      );
    }

    const requestHash = computeCanonicalSubmitRequestHash({
      attemptId: attempt.id,
      paperId: attempt.paperId,
      responses: input.responses,
      paletteStatus: input.paletteStatus,
    });

    if (attempt.status === 'EVALUATED') {
      return this.handleAlreadyEvaluatedAttempt(attempt, idempotencyKey, requestHash);
    }

    if (attempt.status === 'SUBMITTED') {
      return this.recoverSubmittedAttemptEvaluation(
        attempt,
        actorUserId,
        idempotencyKey,
        requestHash
      );
    }

    const currentNow = this.now();
    const domainState = toDomainAttemptState(attempt);
    const expiresAtMs = attempt.expiresAt ? Date.parse(attempt.expiresAt) : Number.NaN;
    const isExpired = Number.isFinite(expiresAtMs) && currentNow.getTime() >= expiresAtMs;

    let submittedTransition;
    let authoritativeResponses: Record<string, string>;
    let authoritativePalette: Record<string, string>;

    if (isExpired) {
      // Zero grace period: automatic expiry submission evaluates last server-synced responses.
      submittedTransition = submitAttemptOnExpiry({
        attempt: domainState,
        now: currentNow,
        actorUserId,
        sessionToken: input.sessionToken,
      });
      authoritativeResponses = attempt.responses;
      authoritativePalette = attempt.paletteStatus;
    } else {
      if (attempt.activeSessionToken !== null) {
        submittedTransition = submitAttemptManually({
          attempt: domainState,
          actorUserId,
          sessionToken: input.sessionToken ?? '',
          submittedAt: currentNow,
        });
      } else {
        if (input.sessionToken && input.sessionToken.trim().length > 0) {
          throw new SessionConflictError('Attempt does not match expected session token.');
        }
        submittedTransition = submitAttemptManually({
          attempt: { ...domainState, activeSessionToken: 'legacy-no-token' },
          actorUserId,
          sessionToken: 'legacy-no-token',
          submittedAt: currentNow,
        });
      }
      authoritativeResponses = sortRecordKeys(input.responses ?? attempt.responses);
      authoritativePalette = sortRecordKeys(input.paletteStatus ?? attempt.paletteStatus);
    }

    return this.executeAtomicSubmitAndEvaluate({
      submittedAttempt: submittedTransition.attempt,
      actorUserId,
      sessionToken: input.sessionToken,
      idempotencyKey,
      requestHash,
      responses: authoritativeResponses,
      paletteStatus: authoritativePalette,
    });
  }

  private async handleAlreadyEvaluatedAttempt(
    attempt: StoredAttemptRecord,
    idempotencyKey: string,
    requestHash: string
  ): Promise<EvaluatedAttemptReview> {
    if (attempt.submitIdempotencyKey !== idempotencyKey) {
      throw new AttemptAlreadyEvaluatedError(
        'This attempt has already been submitted and evaluated.'
      );
    }
    if (attempt.submitRequestHash !== requestHash) {
      throw new IdempotencyConflictError(
        'Idempotency key reused with a different submission payload.'
      );
    }

    const existingReview = await this.repo.getCurrentEvaluationReview(attempt.id);
    if (!existingReview) {
      throw new AttemptNotFoundError(
        'Stored evaluation record could not be retrieved for replay.'
      );
    }
    return existingReview;
  }

  private async recoverSubmittedAttemptEvaluation(
    attempt: StoredAttemptRecord,
    actorUserId: string,
    idempotencyKey: string,
    requestHash: string
  ): Promise<EvaluatedAttemptReview> {
    if (attempt.submitIdempotencyKey && attempt.submitIdempotencyKey !== idempotencyKey) {
      throw new AttemptAlreadyEvaluatedError(
        'This attempt has already been submitted with a different idempotency key.'
      );
    }
    if (attempt.submitRequestHash && attempt.submitRequestHash !== requestHash) {
      throw new IdempotencyConflictError(
        'Idempotency key reused with a different submission payload.'
      );
    }

    const existingReview = await this.repo.getCurrentEvaluationReview(attempt.id);
    if (existingReview) {
      return existingReview;
    }

    return this.executeAtomicSubmitAndEvaluate({
      submittedAttempt: toDomainAttemptState(attempt),
      actorUserId,
      sessionToken: attempt.activeSessionToken ?? undefined,
      idempotencyKey,
      requestHash,
      responses: attempt.responses,
      paletteStatus: attempt.paletteStatus,
    });
  }

  private async executeAtomicSubmitAndEvaluate(params: {
    submittedAttempt: AttemptState;
    actorUserId: string;
    sessionToken?: string;
    idempotencyKey: string;
    requestHash: string;
    responses: Record<string, string>;
    paletteStatus: Record<string, string>;
  }): Promise<EvaluatedAttemptReview> {
    const questions = await this.repo.listPaperQuestionsWithCurrentAnswerKeys(
      params.submittedAttempt.paperVersionId
    );
    if (questions.length === 0) {
      throw new PaperNotFoundError(
        `No questions or current answer keys found for paper "${params.submittedAttempt.paperVersionId}".`
      );
    }

    const domainQuestions: AssessmentQuestion[] = questions.map((q) => ({
      id: q.id,
      questionNumber: q.questionNumber,
      section: q.section,
      options: Object.entries(q.options).map(([id, content]) => ({ id, content })),
      positiveMarks: q.marks,
      negativeMarks: q.negativeMarks,
    }));

    const domainAnswerKeys: DomainAnswerKey[] = questions.map((q) => ({
      questionId: q.id,
      correctOptionId: q.correctOption,
      positiveMarks: q.marks,
      negativeMarks: q.negativeMarks,
    }));

    const domainResponses: StudentResponse[] = questions.map((q) => ({
      questionId: q.id,
      selectedOptionId: params.responses[q.id] ?? null,
    }));

    const negativeMarkingEnabled = questions.some((q) => q.negativeMarks > 0);
    const assessmentResult = scoreAssessment({
      questions: domainQuestions,
      answerKeys: domainAnswerKeys,
      responses: domainResponses,
      config: {
        negativeMarkingEnabled,
        scoreFloor: 0,
      },
    });

    const evaluatedAtDate = this.now();
    const submittedMs = params.submittedAttempt.submittedAt
      ? Date.parse(params.submittedAttempt.submittedAt)
      : evaluatedAtDate.getTime();
    const effectiveEvalDate =
      evaluatedAtDate.getTime() < submittedMs ? new Date(submittedMs) : evaluatedAtDate;

    const evaluatedTransition = markAttemptEvaluated({
      attempt: params.submittedAttempt,
      evaluatedAt: effectiveEvalDate,
      actorUserId: params.actorUserId,
    });

    const questionById = new Map(questions.map((q) => [q.id, q]));
    const evaluationItems: EvaluationItemPersistenceInput[] =
      assessmentResult.questionEvaluations.map((ev) => {
        const sourceQ = questionById.get(ev.questionId)!;
        return {
          questionId: ev.questionId,
          answerKeyId: sourceQ.answerKeyId,
          answerKeyRevision: sourceQ.answerKeyRevision,
          selectedOption: ev.selectedOptionId,
          status: ev.status,
          isCorrect: ev.isCorrect,
          marksAwarded: ev.marksAwarded,
          maxMarks: ev.maxMarks,
        };
      });

    const txOutcome = await this.repo.finalizeAttemptSubmissionAndEvaluationTx({
      attemptId: params.submittedAttempt.id,
      actorUserId: params.actorUserId,
      sessionToken: params.sessionToken,
      idempotencyKey: params.idempotencyKey,
      requestHash: params.requestHash,
      submittedAt: params.submittedAttempt.submittedAt!,
      submissionReason: params.submittedAttempt.submissionReason!,
      responses: params.responses,
      paletteStatus: params.paletteStatus,
      evaluatedAt: evaluatedTransition.attempt.evaluatedAt!,
      result: assessmentResult,
      evaluationItems,
    });

    if (txOutcome.outcome === 'REPLAY_EVALUATED') {
      const existingReview = await this.repo.getCurrentEvaluationReview(
        txOutcome.attempt.id
      );
      if (!existingReview) {
        throw new AttemptNotFoundError(
          'Stored evaluation record could not be retrieved after concurrent finalization.'
        );
      }
      return existingReview;
    }

    const answerKeyReview: EvaluatedQuestionReview[] =
      assessmentResult.questionEvaluations.map((ev) => {
        const sourceQ = questionById.get(ev.questionId)!;
        return {
          questionId: sourceQ.id,
          questionNumber: sourceQ.questionNumber,
          section: sourceQ.section,
          questionText: sourceQ.questionText,
          userOption: ev.selectedOptionId,
          correctOption: sourceQ.correctOption,
          isCorrect: ev.isCorrect,
          marks: ev.marksAwarded,
          explanation: sourceQ.explanation,
        };
      });

    return {
      attemptId: txOutcome.attempt.id,
      paperId: txOutcome.attempt.paperId,
      score: assessmentResult.totalScore,
      maxScore: assessmentResult.maxScore,
      percentage: assessmentResult.percentage,
      correctCount: assessmentResult.correctCount,
      incorrectCount: assessmentResult.incorrectCount,
      unansweredCount: assessmentResult.unansweredCount,
      timeTakenSeconds: computeServerTimeTakenSeconds(
        txOutcome.attempt.startedAt,
        txOutcome.attempt.submittedAt
      ),
      answerKey: answerKeyReview,
    };
  }
}
