import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { StudentPrincipalDto } from '@/src/application/dto/studentAuth';
import type {
  PracticeSessionBundleDto,
  PracticeSessionEvaluatedItemDto,
  PracticeSessionEvaluatedReviewDto,
  PracticeSessionStartDto,
  PracticeSessionStatus,
  PracticeSessionSyncResultDto,
  PracticeSubmissionReason,
  PublicPracticeQuestionDto,
} from '@/src/application/dto/studentPracticeSessions';
import { StudentAuthForbiddenError } from '@/src/application/services/studentAuthService';
import { scoreAssessment } from '@/src/domain/assessment';
import { AttemptOwnershipError } from '@/src/domain/attempts';
import { getDisplayOptionOrder } from '@/lib/optionOrder';

const EXAM_SLUG_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/i;
const DEFAULT_PRACTICE_QUESTION_COUNT = 10;
const MIN_PRACTICE_QUESTION_COUNT = 1;
const MAX_PRACTICE_QUESTION_COUNT = 30;
const CANONICAL_OPTIONS = ['A', 'B', 'C', 'D'] as const;

export class InvalidPracticeSessionInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidPracticeSessionInputError';
  }
}

export class PracticeSessionNotFoundError extends Error {
  constructor(message = 'Practice session not found.') {
    super(message);
    this.name = 'PracticeSessionNotFoundError';
  }
}

export class PracticeSessionConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PracticeSessionConflictError';
  }
}

export class PracticeSessionExpiredError extends Error {
  readonly expiredSessionId?: string;

  constructor(message: string, expiredSessionId?: string) {
    super(message);
    this.name = 'PracticeSessionExpiredError';
    this.expiredSessionId = expiredSessionId;
  }
}

export class PracticeSessionExamClassMismatchError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PracticeSessionExamClassMismatchError';
  }
}

export interface PracticeQuestionBankItem {
  readonly questionId: string;
  readonly questionVersionId: string;
  readonly questionNumber: number;
  readonly sectionName: string;
  readonly questionText: string;
  readonly diagramUrl: string | null;
  readonly options: Readonly<Record<string, string>>;
  readonly answerKeyId: string;
  readonly answerKeyRevision: number;
  readonly correctOption: string;
  readonly marks: number;
  readonly negativeMarks: number;
  readonly explanation: string | null;
}

export interface PracticeSessionItemRecord {
  readonly questionId: string;
  readonly questionVersionId: string;
  readonly position: number;
  readonly selectedOption: string | null;
  readonly answerKeyId: string | null;
  readonly answerKeyRevision: number | null;
  readonly status: 'correct' | 'incorrect' | 'unanswered' | null;
  readonly isCorrect: boolean | null;
  readonly marksAwarded: number;
  readonly maxMarks: number;
}

export interface PracticeSessionRecord {
  readonly id: string;
  readonly userId: string;
  readonly examId: string;
  readonly examSlug: string;
  readonly examName: string;
  readonly targetClass: 6 | 9;
  readonly subjectId: string;
  readonly subjectSlug: string;
  readonly subjectName: string;
  readonly status: PracticeSessionStatus;
  readonly submissionReason: PracticeSubmissionReason | null;
  readonly questionCount: number;
  readonly durationMinutes: number;
  readonly startedAt: string;
  readonly expiresAt: string;
  readonly submittedAt: string | null;
  readonly evaluatedAt: string | null;
  readonly activeSessionToken: string;
  readonly questionOrder: readonly string[];
  readonly questionOptionOrders: Readonly<Record<string, readonly string[]>>;
  readonly responses: Readonly<Record<string, string>>;
  readonly lastSyncVersion: number;
  readonly submitIdempotencyKey: string | null;
  readonly submitRequestHash: string | null;
  readonly totalScore: number;
  readonly rawScore: number;
  readonly maxScore: number;
  readonly percentage: number;
  readonly accuracy: number;
  readonly correctCount: number;
  readonly incorrectCount: number;
  readonly unansweredCount: number;
  readonly items: readonly PracticeSessionItemRecord[];
}

export interface PracticeSessionRepository {
  startOrResumeSessionTx(params: {
    studentUserId: string;
    examSlug: string;
    targetClass: 6 | 9;
    subjectId: string;
    questionCount: number;
    newSessionId: string;
    newSessionToken: string;
  }): Promise<{ resumed: boolean; session: PracticeSessionRecord }>;
  getSessionByIdForOwner(
    sessionId: string,
    studentUserId: string
  ): Promise<PracticeSessionRecord | null>;
  loadPinnedPublicQuestions(
    sessionId: string
  ): Promise<readonly Omit<PracticeQuestionBankItem, 'answerKeyId' | 'answerKeyRevision' | 'correctOption' | 'negativeMarks' | 'explanation'>[] | readonly PracticeQuestionBankItem[]>;
  loadPinnedAnswerKeysForEvaluation(
    sessionId: string
  ): Promise<readonly PracticeQuestionBankItem[]>;
  syncResponsesTx(params: {
    sessionId: string;
    studentUserId: string;
    sessionToken: string;
    expectedSyncVersion: number;
    responses: Readonly<Record<string, string>>;
  }): Promise<PracticeSessionSyncResultDto>;
  finalizeEvaluationTx(params: {
    sessionId: string;
    actorUserId: string;
    sessionToken?: string;
    idempotencyKey: string;
    requestHash: string;
    submissionReason: PracticeSubmissionReason;
    responses: Readonly<Record<string, string>>;
    totalScore: number;
    rawScore: number;
    maxScore: number;
    percentage: number;
    accuracy: number;
    correctCount: number;
    incorrectCount: number;
    unansweredCount: number;
    items: readonly PracticeSessionItemRecord[];
  }): Promise<{
    outcome: 'EVALUATED' | 'IDEMPOTENT_REPLAY';
    session: PracticeSessionRecord;
  }>;
}

export interface StartOrResumePracticeInput {
  readonly examSlug?: string;
  readonly subjectId?: string;
  readonly targetClass?: 6 | 9;
  readonly questionCount?: number;
  readonly intent?: 'start' | 'resume';
  readonly expectedSessionId?: string;
}

export interface SyncPracticeResponsesInput {
  readonly sessionId: string;
  readonly sessionToken: string;
  readonly expectedSyncVersion: number;
  readonly responses: unknown;
}

export interface SubmitPracticeSessionInput {
  readonly sessionId: string;
  readonly sessionToken?: string;
  readonly idempotencyKey: string;
  readonly responses?: unknown;
}

function assertActiveStudent(student: StudentPrincipalDto): void {
  if (student.accountType !== 'student' || !student.roles.includes('student')) {
    throw new StudentAuthForbiddenError('Student role assignment is required.');
  }
  if (student.accountStatus !== 'active') {
    throw new StudentAuthForbiddenError('Student account is not active.');
  }
}

function normalizeExamSlug(rawSlug?: string): string {
  const normalized = (rawSlug ?? 'aissee').trim().toLowerCase();
  if (!normalized || !EXAM_SLUG_REGEX.test(normalized)) {
    throw new InvalidPracticeSessionInputError('examSlug must be a valid exam identifier.');
  }
  return normalized;
}

function normalizeTargetClass(
  student: StudentPrincipalDto,
  requestedClass?: 6 | 9
): 6 | 9 {
  const studentClass =
    student.targetClass === 6 || student.targetClass === 9 ? student.targetClass : null;
  if (requestedClass !== undefined && requestedClass !== 6 && requestedClass !== 9) {
    throw new InvalidPracticeSessionInputError('targetClass must be 6 or 9.');
  }
  if (studentClass && requestedClass !== undefined && requestedClass !== studentClass) {
    throw new PracticeSessionExamClassMismatchError(
      `Practice sessions are scoped to your registered Class ${studentClass}.`
    );
  }
  if (requestedClass !== undefined) {
    return requestedClass;
  }
  if (studentClass) {
    return studentClass;
  }
  throw new InvalidPracticeSessionInputError('Student targetClass is required.');
}

function normalizeSubjectId(subjectId?: string): string {
  if (typeof subjectId !== 'string' || !subjectId.trim()) {
    throw new InvalidPracticeSessionInputError('subjectId is required.');
  }
  return subjectId.trim();
}

function normalizeQuestionCount(questionCount?: number): number {
  if (questionCount === undefined) {
    return DEFAULT_PRACTICE_QUESTION_COUNT;
  }
  if (
    typeof questionCount !== 'number' ||
    !Number.isInteger(questionCount) ||
    questionCount < MIN_PRACTICE_QUESTION_COUNT ||
    questionCount > MAX_PRACTICE_QUESTION_COUNT
  ) {
    throw new InvalidPracticeSessionInputError(
      `questionCount must be an integer between ${MIN_PRACTICE_QUESTION_COUNT} and ${MAX_PRACTICE_QUESTION_COUNT}.`
    );
  }
  return questionCount;
}

function normalizeNonEmptyId(value: string, label: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new InvalidPracticeSessionInputError(`${label} is required.`);
  }
  return value.trim();
}

function canonicalizeResponses(
  rawResponses: unknown,
  allowedQuestionIds?: ReadonlySet<string>
): Record<string, string> {
  if (rawResponses === undefined) {
    return {};
  }
  if (
    rawResponses === null ||
    typeof rawResponses !== 'object' ||
    Array.isArray(rawResponses)
  ) {
    throw new InvalidPracticeSessionInputError('responses must be a JSON object.');
  }

  const entries = Object.entries(rawResponses as Record<string, unknown>).sort(([a], [b]) =>
    a.localeCompare(b)
  );
  const out: Record<string, string> = {};

  for (const [qId, rawVal] of entries) {
    if (!qId.trim()) {
      throw new InvalidPracticeSessionInputError('Response question ID cannot be blank.');
    }
    if (allowedQuestionIds && !allowedQuestionIds.has(qId)) {
      throw new InvalidPracticeSessionInputError(
        `Response references unknown question "${qId}".`
      );
    }
    if (rawVal === null || rawVal === undefined) {
      continue;
    }
    if (typeof rawVal !== 'string') {
      throw new InvalidPracticeSessionInputError(
        `Selected option for question "${qId}" must be a string.`
      );
    }
    const trimmed = rawVal.trim().toUpperCase();
    if (!trimmed) {
      continue;
    }
    if (!CANONICAL_OPTIONS.includes(trimmed as (typeof CANONICAL_OPTIONS)[number])) {
      throw new InvalidPracticeSessionInputError(
        `Selected option "${rawVal}" for question "${qId}" is invalid.`
      );
    }
    out[qId] = trimmed;
  }

  return out;
}

function computeSubmissionRequestHash(
  sessionId: string,
  canonicalResponses: Readonly<Record<string, string>>
): string {
  return createHash('sha256')
    .update(JSON.stringify({ sessionId, responses: canonicalResponses }))
    .digest('hex');
}

function computeTimeTakenSeconds(startedAtIso: string, submittedAtIso: string): number {
  const startMs = Date.parse(startedAtIso);
  const endMs = Date.parse(submittedAtIso);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs < startMs) {
    return 0;
  }
  return Math.max(0, Math.round((endMs - startMs) / 1000));
}

function toPublicQuestionDto(
  q: {
    questionId: string;
    questionVersionId: string;
    questionNumber: number;
    sectionName: string;
    questionText: string;
    diagramUrl: string | null;
    options: Readonly<Record<string, string>>;
    marks: number;
  },
  index: number
): PublicPracticeQuestionDto {
  return {
    id: q.questionId,
    questionVersionId: q.questionVersionId,
    questionNumber: q.questionNumber || index + 1,
    sectionName: q.sectionName,
    questionText: q.questionText,
    diagramUrl: q.diagramUrl,
    options: { ...q.options },
    marks: q.marks,
  };
}

function buildEvaluatedReviewFromSession(
  session: PracticeSessionRecord,
  pinnedKeys: readonly PracticeQuestionBankItem[]
): PracticeSessionEvaluatedReviewDto {
  const keyByQuestionId = new Map(pinnedKeys.map((k) => [k.questionId, k]));
  const itemByQuestionId = new Map(session.items.map((it) => [it.questionId, it]));

  const items: PracticeSessionEvaluatedItemDto[] = session.questionOrder.map((questionId, idx) => {
    const key = keyByQuestionId.get(questionId);
    const saved = itemByQuestionId.get(questionId);
    if (!key) {
      throw new Error(`Missing pinned answer-key details for practice question "${questionId}".`);
    }
    const selectedOption =
      saved?.selectedOption ?? session.responses[questionId] ?? null;
    const isCorrect =
      saved?.isCorrect ?? (selectedOption !== null && selectedOption === key.correctOption);
    const status =
      saved?.status ??
      (selectedOption === null ? 'unanswered' : isCorrect ? 'correct' : 'incorrect');

    return {
      questionId,
      questionVersionId: saved?.questionVersionId ?? key.questionVersionId,
      questionNumber: key.questionNumber || saved?.position || idx + 1,
      sectionName: key.sectionName,
      questionText: key.questionText,
      diagramUrl: key.diagramUrl,
      options: { ...key.options },
      displayedOptionOrder: getDisplayOptionOrder(session.questionOptionOrders[questionId]),
      selectedOption,
      correctOption: key.correctOption,
      status,
      isCorrect,
      marksAwarded: saved?.marksAwarded ?? (isCorrect ? key.marks : 0),
      maxMarks: saved?.maxMarks ?? key.marks,
      explanation: key.explanation ?? null,
    };
  });

  const submittedAt = session.submittedAt ?? session.evaluatedAt ?? session.startedAt;
  const evaluatedAt = session.evaluatedAt ?? submittedAt;

  return {
    status: 'EVALUATED',
    sessionId: session.id,
    examSlug: session.examSlug,
    examName: session.examName,
    targetClass: session.targetClass,
    subjectId: session.subjectId,
    subjectSlug: session.subjectSlug,
    subjectName: session.subjectName,
    submissionReason: session.submissionReason ?? 'USER_SUBMITTED',
    startedAt: session.startedAt,
    submittedAt,
    evaluatedAt,
    timeTakenSeconds: computeTimeTakenSeconds(session.startedAt, submittedAt),
    score: session.totalScore,
    rawScore: session.rawScore,
    maxScore: session.maxScore,
    percentage: session.percentage,
    accuracy: session.accuracy,
    correctCount: session.correctCount,
    incorrectCount: session.incorrectCount,
    unansweredCount: session.unansweredCount,
    items,
  };
}

export class StudentPracticeSessionService {
  constructor(
    private readonly repo: PracticeSessionRepository,
    private readonly nowProvider: () => Date = () => new Date(),
    private readonly generateId: () => string = () => randomUUID()
  ) {}

  async startOrResumeSession(
    student: StudentPrincipalDto,
    input: StartOrResumePracticeInput
  ): Promise<PracticeSessionStartDto> {
    assertActiveStudent(student);
    const examSlug = normalizeExamSlug(input.examSlug);
    const targetClass = normalizeTargetClass(student, input.targetClass);
    const subjectId = normalizeSubjectId(input.subjectId);
    const questionCount = normalizeQuestionCount(input.questionCount);
    const intent = input.intent === 'resume' ? 'resume' : 'start';

    const invokeStart = () =>
      this.repo.startOrResumeSessionTx({
        studentUserId: student.id,
        examSlug,
        targetClass,
        subjectId,
        questionCount,
        newSessionId: this.generateId(),
        newSessionToken: randomBytes(24).toString('hex'),
      });

    let result: { resumed: boolean; session: PracticeSessionRecord };
    try {
      result = await invokeStart();
    } catch (err) {
      if (err instanceof PracticeSessionExpiredError && err.expiredSessionId) {
        await this.finalizeDbConfirmedExpiredSession(student, err.expiredSessionId);
        if (intent === 'resume') {
          throw err;
        }
        result = await invokeStart();
      } else {
        throw err;
      }
    }

    if (
      input.expectedSessionId &&
      input.expectedSessionId.trim() &&
      result.session.id !== input.expectedSessionId.trim()
    ) {
      throw new PracticeSessionConflictError('Active practice session ID does not match expected session.');
    }

    return {
      resumed: result.resumed,
      sessionId: result.session.id,
      examSlug: result.session.examSlug,
      examName: result.session.examName,
      targetClass: result.session.targetClass,
      subjectId: result.session.subjectId,
      subjectSlug: result.session.subjectSlug,
      subjectName: result.session.subjectName,
      status: result.session.status,
      questionCount: result.session.questionCount,
      durationMinutes: result.session.durationMinutes,
      startedAt: result.session.startedAt,
      expiresAt: result.session.expiresAt,
      serverTime: this.nowProvider().toISOString(),
      activeSessionToken: result.session.activeSessionToken,
      questionOrder: [...result.session.questionOrder],
      questionOptionOrders: { ...result.session.questionOptionOrders },
      responses: { ...result.session.responses },
      lastSyncVersion: result.session.lastSyncVersion,
      maxScore: result.session.maxScore,
    };
  }

  async getSessionBundle(
    student: StudentPrincipalDto,
    sessionId: string
  ): Promise<PracticeSessionBundleDto> {
    assertActiveStudent(student);
    const normalizedSessionId = normalizeNonEmptyId(sessionId, 'sessionId');

    const session = await this.repo.getSessionByIdForOwner(normalizedSessionId, student.id);
    if (!session) {
      throw new PracticeSessionNotFoundError();
    }
    if (session.userId !== student.id) {
      throw new AttemptOwnershipError('Cannot access another student practice session.');
    }

    const publicQuestionsRaw = await this.repo.loadPinnedPublicQuestions(session.id);
    const publicByQuestionId = new Map(publicQuestionsRaw.map((q) => [q.questionId, q]));
    const orderedQuestions: PublicPracticeQuestionDto[] = session.questionOrder.map(
      (qId, index) => {
        const q = publicByQuestionId.get(qId);
        if (!q) {
          throw new Error(`Missing pinned question "${qId}" for practice session.`);
        }
        return toPublicQuestionDto(q, index);
      }
    );

    let review: PracticeSessionEvaluatedReviewDto | null = null;
    if (session.status === 'EVALUATED') {
      const pinnedKeys = await this.repo.loadPinnedAnswerKeysForEvaluation(session.id);
      review = buildEvaluatedReviewFromSession(session, pinnedKeys);
    }

    return {
      sessionId: session.id,
      examSlug: session.examSlug,
      examName: session.examName,
      targetClass: session.targetClass,
      subjectId: session.subjectId,
      subjectSlug: session.subjectSlug,
      subjectName: session.subjectName,
      status: session.status,
      questionCount: session.questionCount,
      durationMinutes: session.durationMinutes,
      startedAt: session.startedAt,
      expiresAt: session.expiresAt,
      serverTime: this.nowProvider().toISOString(),
      activeSessionToken: session.status === 'IN_PROGRESS' ? session.activeSessionToken : null,
      questionOrder: [...session.questionOrder],
      questionOptionOrders: { ...session.questionOptionOrders },
      responses: { ...session.responses },
      lastSyncVersion: session.lastSyncVersion,
      maxScore: session.maxScore,
      questions: orderedQuestions,
      review,
    };
  }

  async syncResponses(
    student: StudentPrincipalDto,
    input: SyncPracticeResponsesInput
  ): Promise<PracticeSessionSyncResultDto> {
    assertActiveStudent(student);
    const sessionId = normalizeNonEmptyId(input.sessionId, 'sessionId');
    const sessionToken = normalizeNonEmptyId(input.sessionToken, 'sessionToken');
    if (
      typeof input.expectedSyncVersion !== 'number' ||
      !Number.isInteger(input.expectedSyncVersion) ||
      input.expectedSyncVersion < 0
    ) {
      throw new InvalidPracticeSessionInputError(
        'expectedSyncVersion must be a non-negative integer.'
      );
    }

    const session = await this.repo.getSessionByIdForOwner(sessionId, student.id);
    if (!session) {
      throw new PracticeSessionNotFoundError();
    }
    if (session.userId !== student.id) {
      throw new AttemptOwnershipError('Cannot sync another student practice session.');
    }

    const allowedQuestionIds = new Set(session.questionOrder);
    const canonicalResponses = canonicalizeResponses(input.responses, allowedQuestionIds);

    return this.repo.syncResponsesTx({
      sessionId,
      studentUserId: student.id,
      sessionToken,
      expectedSyncVersion: input.expectedSyncVersion,
      responses: canonicalResponses,
    });
  }

  async submitAndEvaluateSession(
    student: StudentPrincipalDto,
    input: SubmitPracticeSessionInput
  ): Promise<PracticeSessionEvaluatedReviewDto> {
    assertActiveStudent(student);
    const sessionId = normalizeNonEmptyId(input.sessionId, 'sessionId');
    const idempotencyKey = normalizeNonEmptyId(input.idempotencyKey, 'idempotencyKey');

    const session = await this.repo.getSessionByIdForOwner(sessionId, student.id);
    if (!session) {
      throw new PracticeSessionNotFoundError();
    }
    if (session.userId !== student.id) {
      throw new AttemptOwnershipError('Cannot submit another student practice session.');
    }

    const allowedQuestionIds = new Set(session.questionOrder);
    const callerResponses =
      input.responses !== undefined
        ? canonicalizeResponses(input.responses, allowedQuestionIds)
        : undefined;

    const nowMs = this.nowProvider().getTime();
    const expiresMs = Date.parse(session.expiresAt);
    const isExpiredByServiceClock = Number.isFinite(expiresMs) && nowMs >= expiresMs;

    const submissionReason: PracticeSubmissionReason =
      session.status === 'EVALUATED'
        ? session.submissionReason ?? 'USER_SUBMITTED'
        : isExpiredByServiceClock
          ? 'TIME_EXPIRED'
          : 'USER_SUBMITTED';

    if (submissionReason === 'USER_SUBMITTED' && session.status !== 'EVALUATED') {
      const token =
        typeof input.sessionToken === 'string' && input.sessionToken.trim()
          ? input.sessionToken.trim()
          : '';
      if (!token || token !== session.activeSessionToken) {
        throw new PracticeSessionConflictError('Practice session token mismatch.');
      }
    }

    const effectiveResponses: Record<string, string> =
      session.status === 'EVALUATED'
        ? { ...session.responses }
        : submissionReason === 'TIME_EXPIRED'
          ? { ...session.responses }
          : callerResponses ?? { ...session.responses };

    const requestHash = computeSubmissionRequestHash(
      session.id,
      callerResponses ?? session.responses
    );

    return this.executeFinalization(student, session, {
      submissionReason,
      idempotencyKey,
      sessionToken: input.sessionToken,
      effectiveResponses,
      requestHash,
    });
  }

  /**
   * Internal DB-authoritative expiry finalization used when PostgreSQL reports
   * an expired active session (P0422). Bypasses application clock checks and
   * student session tokens so PostgreSQL clock_timestamp() remains the sole authority.
   */
  private async finalizeDbConfirmedExpiredSession(
    student: StudentPrincipalDto,
    expiredSessionId: string
  ): Promise<void> {
    const normalizedSessionId = normalizeNonEmptyId(expiredSessionId, 'sessionId');
    const session = await this.repo.getSessionByIdForOwner(normalizedSessionId, student.id);
    if (!session || session.status === 'EVALUATED') {
      return;
    }

    const persistedResponses = { ...session.responses };
    const requestHash = computeSubmissionRequestHash(session.id, persistedResponses);

    try {
      await this.executeFinalization(student, session, {
        submissionReason: 'TIME_EXPIRED',
        idempotencyKey: `auto-expire-${session.id}`,
        sessionToken: undefined,
        effectiveResponses: persistedResponses,
        requestHash,
      });
    } catch (err) {
      if (err instanceof PracticeSessionConflictError) {
        const latest = await this.repo.getSessionByIdForOwner(session.id, student.id);
        if (latest?.status === 'EVALUATED') {
          return;
        }
      }
      throw err;
    }
  }

  private async executeFinalization(
    student: StudentPrincipalDto,
    session: PracticeSessionRecord,
    params: {
      submissionReason: PracticeSubmissionReason;
      idempotencyKey: string;
      sessionToken?: string;
      effectiveResponses: Record<string, string>;
      requestHash: string;
    }
  ): Promise<PracticeSessionEvaluatedReviewDto> {
    const pinnedKeys = await this.repo.loadPinnedAnswerKeysForEvaluation(session.id);
    const keyByQuestionId = new Map(pinnedKeys.map((k) => [k.questionId, k]));

    const orderedKeys = session.questionOrder.map((qId, idx) => {
      const found = keyByQuestionId.get(qId);
      if (!found) {
        throw new Error(`Missing pinned answer key for practice question "${qId}".`);
      }
      return {
        ...found,
        questionNumber: found.questionNumber || idx + 1,
      };
    });

    const assessmentResult = scoreAssessment({
      questions: orderedKeys.map((k) => ({
        id: k.questionId,
        questionNumber: k.questionNumber,
        section: k.sectionName,
        options: Object.entries(k.options).map(([id, content]) => ({ id, content })),
        positiveMarks: k.marks,
        negativeMarks: k.negativeMarks,
      })),
      answerKeys: orderedKeys.map((k) => ({
        questionId: k.questionId,
        correctOptionId: k.correctOption,
        positiveMarks: k.marks,
        negativeMarks: k.negativeMarks,
      })),
      responses: Object.entries(params.effectiveResponses).map(
        ([questionId, selectedOptionId]) => ({
          questionId,
          selectedOptionId,
        })
      ),
      config: {
        negativeMarkingEnabled: false,
        scoreFloor: 0,
      },
    });

    const itemByQuestionId = new Map(session.items.map((it) => [it.questionId, it]));
    const evaluatedItems: PracticeSessionItemRecord[] =
      assessmentResult.questionEvaluations.map((ev, index) => {
        const key = keyByQuestionId.get(ev.questionId)!;
        const existingItem = itemByQuestionId.get(ev.questionId);
        return {
          questionId: ev.questionId,
          questionVersionId: existingItem?.questionVersionId ?? key.questionVersionId,
          position: existingItem?.position ?? index + 1,
          selectedOption: ev.selectedOptionId,
          answerKeyId: key.answerKeyId,
          answerKeyRevision: key.answerKeyRevision,
          status: ev.status,
          isCorrect: ev.isCorrect,
          marksAwarded: ev.marksAwarded,
          maxMarks: ev.maxMarks,
        };
      });

    const finalized = await this.repo.finalizeEvaluationTx({
      sessionId: session.id,
      actorUserId: student.id,
      sessionToken: params.sessionToken,
      idempotencyKey: params.idempotencyKey,
      requestHash: params.requestHash,
      submissionReason: params.submissionReason,
      responses: params.effectiveResponses,
      totalScore: assessmentResult.totalScore,
      rawScore: assessmentResult.rawScore,
      maxScore: assessmentResult.maxScore,
      percentage: assessmentResult.percentage,
      accuracy: assessmentResult.accuracy,
      correctCount: assessmentResult.correctCount,
      incorrectCount: assessmentResult.incorrectCount,
      unansweredCount: assessmentResult.unansweredCount,
      items: evaluatedItems,
    });

    return buildEvaluatedReviewFromSession(finalized.session, orderedKeys);
  }
}
