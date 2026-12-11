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

export interface ClaimAttemptSubmittedInput {
  attemptId: string;
  submittedAt: string;
  submissionReason: SubmissionReason;
  idempotencyKey: string;
  requestHash: string;
  responses: Record<string, string>;
  paletteStatus: Record<string, string>;
}

export type ClaimAttemptSubmittedResult =
  | { claimed: true; attempt: StoredAttemptRecord }
  | { claimed: false; latestAttempt: StoredAttemptRecord | null };

export interface PersistEvaluationInput {
  attemptId: string;
  actorUserId: string;
  evaluatedAt: string;
  result: AssessmentResult;
  evaluationItems: EvaluationItemPersistenceInput[];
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
  insertStartedAttempt(record: StoredAttemptRecord): Promise<StoredAttemptRecord>;
  listPaperQuestionsWithCurrentAnswerKeys(
    paperId: string
  ): Promise<StoredQuestionWithAnswerKey[]>;
  claimAttemptSubmitted(
    input: ClaimAttemptSubmittedInput
  ): Promise<ClaimAttemptSubmittedResult>;
  persistEvaluationAndFinalizeAttempt(
    input: PersistEvaluationInput
  ): Promise<StoredAttemptRecord>;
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
        if (!isExpired && existing.startedAt && existing.activeSessionToken) {
          return {
            attemptId: existing.id,
            paperId: existing.paperId,
            status: existing.status,
            startedAt: existing.startedAt,
            expiresAt: existing.expiresAt,
            durationMinutes: existing.durationMinutes,
            activeSessionToken: existing.activeSessionToken,
            responses: existing.responses,
            paletteStatus: existing.paletteStatus,
            lastSyncVersion: existing.lastSyncVersion,
            resumed: true,
          };
        }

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

    const persisted = await this.repo.insertStartedAttempt({
      id: started.attempt.id,
      userId: actorUserId,
      paperId: paper.id,
      durationMinutes: paper.durationMinutes,
      status: 'IN_PROGRESS',
      createdAt: started.attempt.createdAt,
      startedAt: started.attempt.startedAt,
      expiresAt: started.attempt.expiresAt,
      submittedAt: null,
      evaluatedAt: null,
      submissionReason: null,
      activeSessionToken: started.attempt.activeSessionToken,
      submitIdempotencyKey: null,
      submitRequestHash: null,
      responses: {},
      paletteStatus: {},
      lastSyncVersion: 0,
      score: 0,
      maxScore: paper.totalMarks,
      isSubmitted: false,
      completedAt: null,
    });

    return {
      attemptId: persisted.id,
      paperId: persisted.paperId,
      status: persisted.status,
      startedAt: persisted.startedAt!,
      expiresAt: persisted.expiresAt!,
      durationMinutes: persisted.durationMinutes,
      activeSessionToken: persisted.activeSessionToken!,
      responses: persisted.responses,
      paletteStatus: persisted.paletteStatus,
      lastSyncVersion: persisted.lastSyncVersion,
      resumed: false,
    };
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

    // Status is CREATED or IN_PROGRESS: enforce domain transition using server UTC clock.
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
        // Legacy pre-002 IN_PROGRESS attempts lack an active_session_token; validate ownership/clock cleanly.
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

    const claimResult = await this.repo.claimAttemptSubmitted({
      attemptId: attempt.id,
      submittedAt: submittedTransition.attempt.submittedAt!,
      submissionReason: submittedTransition.attempt.submissionReason!,
      idempotencyKey,
      requestHash,
      responses: authoritativeResponses,
      paletteStatus: authoritativePalette,
    });

    if (!claimResult.claimed) {
      const latest = claimResult.latestAttempt;
      if (!latest) {
        throw new AttemptNotFoundError('Attempt no longer exists.');
      }
      if (latest.status === 'EVALUATED') {
        return this.handleAlreadyEvaluatedAttempt(latest, idempotencyKey, requestHash);
      }
      if (latest.status === 'SUBMITTED') {
        return this.recoverSubmittedAttemptEvaluation(
          latest,
          actorUserId,
          idempotencyKey,
          requestHash
        );
      }
      throw new AttemptAlreadyEvaluatedError('Attempt could not be claimed for submission.');
    }

    return this.evaluateAndPersistSubmittedAttempt(claimResult.attempt, actorUserId);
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

    return this.evaluateAndPersistSubmittedAttempt(attempt, actorUserId);
  }

  private async evaluateAndPersistSubmittedAttempt(
    submittedAttempt: StoredAttemptRecord,
    actorUserId: string
  ): Promise<EvaluatedAttemptReview> {
    const questions = await this.repo.listPaperQuestionsWithCurrentAnswerKeys(
      submittedAttempt.paperId
    );
    if (questions.length === 0) {
      throw new PaperNotFoundError(
        `No questions or current answer keys found for paper "${submittedAttempt.paperId}".`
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
      selectedOptionId: submittedAttempt.responses[q.id] ?? null,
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
    const submittedMs = submittedAttempt.submittedAt
      ? Date.parse(submittedAttempt.submittedAt)
      : evaluatedAtDate.getTime();
    const effectiveEvalDate =
      evaluatedAtDate.getTime() < submittedMs ? new Date(submittedMs) : evaluatedAtDate;

    const evaluatedTransition = markAttemptEvaluated({
      attempt: toDomainAttemptState(submittedAttempt),
      evaluatedAt: effectiveEvalDate,
      actorUserId,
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

    const finalizedAttempt = await this.repo.persistEvaluationAndFinalizeAttempt({
      attemptId: submittedAttempt.id,
      actorUserId,
      evaluatedAt: evaluatedTransition.attempt.evaluatedAt!,
      result: assessmentResult,
      evaluationItems,
    });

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
      attemptId: finalizedAttempt.id,
      paperId: finalizedAttempt.paperId,
      score: assessmentResult.totalScore,
      maxScore: assessmentResult.maxScore,
      percentage: assessmentResult.percentage,
      correctCount: assessmentResult.correctCount,
      incorrectCount: assessmentResult.incorrectCount,
      unansweredCount: assessmentResult.unansweredCount,
      timeTakenSeconds: computeServerTimeTakenSeconds(
        finalizedAttempt.startedAt,
        finalizedAttempt.submittedAt
      ),
      answerKey: answerKeyReview,
    };
  }
}
