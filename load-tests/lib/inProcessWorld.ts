import { randomUUID } from 'node:crypto';
import type { EvaluatedAttemptReview } from '@/src/application/dto/exam';
import {
  AttemptNotFoundError,
  AttemptSubmissionService,
  IdempotencyConflictError,
  SyncVersionConflictError,
  type AttemptSubmissionRepository,
  type FinalizeAttemptEvaluationTxInput,
  type FinalizeAttemptEvaluationTxResult,
  type ResumeExistingAttemptTxInput,
  type StartOrResumeAttemptTxInput,
  type StoredAttemptRecord,
  type StoredPaperRecord,
  type StoredQuestionWithAnswerKey,
  type SyncAttemptResponsesTxInput,
  type SyncResponsesResult,
} from '@/src/application/services/attemptSubmissionService';
import {
  StudentAuthService,
  type StoredStudentAuthBundle,
  type StudentAuthRepository,
  type StudentSessionBundle,
} from '@/src/application/services/studentAuthService';
import {
  StudentDashboardService,
  type StudentDashboardAttemptRecord,
  type StudentDashboardPaperRecord,
  type StudentDashboardRepository,
} from '@/src/application/services/studentDashboardService';
import {
  StudentMocksService,
  type PublishedGeneratedMockRecord,
  type StudentMockAttemptSummaryRecord,
  type StudentMockEvaluationSummaryRecord,
  type StudentMocksRepository,
} from '@/src/application/services/studentMocksService';
import {
  PracticeSessionConflictError,
  PracticeSessionExpiredError,
  PracticeSessionNotFoundError,
  StudentPracticeSessionService,
  type PracticeQuestionBankItem,
  type PracticeSessionRecord,
  type PracticeSessionRepository,
} from '@/src/application/services/studentPracticeSessionService';
import {
  AttemptExpiredError,
  AttemptOwnershipError,
  SessionConflictError,
} from '@/src/domain/attempts';
import { hashPin } from '@/src/infrastructure/auth/pinHasher';
import {
  type AuthSession,
  type ConsentRecord,
  type IdentityAccount,
  type StudentCredentialState,
  type UserRoleType,
} from '@/src/domain/identity';
import {
  buildSyntheticPaperFixture,
  buildSyntheticStudentCohort,
  getSyntheticDefaultPin,
  type SyntheticPaperFixture,
  type SyntheticStudentRecord,
} from './fixtures';

class AsyncMutex {
  private queue: Promise<void> = Promise.resolve();

  async runExclusive<T>(fn: () => Promise<T> | T): Promise<T> {
    let release!: () => void;
    const prev = this.queue;
    this.queue = new Promise<void>((resolve) => {
      release = resolve;
    });
    await prev;
    try {
      return await fn();
    } finally {
      release();
    }
  }
}

export interface InProcessSimulationWorld {
  readonly cohort: readonly SyntheticStudentRecord[];
  readonly paperFixture: SyntheticPaperFixture;
  readonly studentAuthService: StudentAuthService;
  readonly studentDashboardService: StudentDashboardService;
  readonly studentMocksService: StudentMocksService;
  readonly attemptSubmissionService: AttemptSubmissionService;
  readonly practiceSessionService: StudentPracticeSessionService;
  readonly studentResultsService: {
    readonly getAttemptResultDetail: (
      student: { readonly id: string },
      attemptId: string
    ) => Promise<EvaluatedAttemptReview>;
  };
  readonly advanceClockSeconds: (seconds: number) => void;
  readonly forceAttemptExpiry: (attemptId: string) => void;
  readonly inspectInvariants: () => {
    readonly duplicateActiveAttempts: number;
    readonly duplicateEvaluations: number;
    readonly totalFormalAttempts: number;
    readonly totalEvaluations: number;
    readonly totalPracticeSessions: number;
    readonly practiceRowsStoredInAttempts: number;
    readonly persistedResponsesByAttemptId: Readonly<Record<string, Readonly<Record<string, string>>>>;
    readonly submissionReasonByAttemptId: Readonly<Record<string, string | null>>;
  };
}

export async function createInProcessSimulationWorld(input: {
  readonly studentCount: number;
  readonly questionCount?: number;
  readonly targetClass?: 6 | 9;
  readonly runPrefix?: string;
}): Promise<InProcessSimulationWorld> {
  let clockOffsetMs = 0;
  const nowDate = (): Date => new Date(Date.now() + clockOffsetMs);
  const nowIso = (): string => nowDate().toISOString();

  const targetClass = input.targetClass ?? 6;
  const runPrefix = input.runPrefix ?? 'sim';
  const cohort = buildSyntheticStudentCohort({
    count: input.studentCount,
    runPrefix,
    targetClass,
  });
  const paperFixture = buildSyntheticPaperFixture({
    examSlug: 'aissee',
    targetClass,
    questionCount: input.questionCount ?? 20,
    durationMinutes: 60,
    runPrefix,
  });

  const sharedPinHash = await hashPin(getSyntheticDefaultPin());

  const profiles = new Map<string, IdentityAccount>();
  const roles = new Map<string, UserRoleType[]>();
  const consents = new Map<string, ConsentRecord[]>();
  const credentials = new Map<
    string,
    { readonly state: StudentCredentialState; readonly pinHash: string }
  >();
  const sessionsByHash = new Map<string, AuthSession>();
  const rateLimits = new Map<string, { count: number; windowStartMs: number }>();

  const attempts = new Map<string, StoredAttemptRecord>();
  const evaluations = new Map<
    string,
    {
      readonly evaluationId: string;
      readonly evaluatedAt: string;
      readonly review: EvaluatedAttemptReview;
    }
  >();
  const evaluationCountsByAttemptId = new Map<string, number>();
  const practiceSessions = new Map<string, PracticeSessionRecord>();
  const mutex = new AsyncMutex();

  for (const s of cohort) {
    const ts = nowIso();
    profiles.set(s.studentId, {
      id: s.studentId,
      accountType: 'student',
      authProvider: 'local_pin',
      externalSubjectId: null,
      displayName: s.displayName,
      targetClass: s.targetClass,
      birthYear: s.birthYear,
      accountStatus: 'active',
      createdAt: ts,
      updatedAt: ts,
    });
    roles.set(s.studentId, ['student']);
    consents.set(s.studentId, [
      {
        id: randomUUID(),
        studentUserId: s.studentId,
        guardianUserId: s.guardianId,
        consentVersion: 'dpdp-load-v1',
        verificationMethod: 'statutory_dpdp_verified',
        legalAssuranceLevel: 'statutory_dpdp_verified',
        consentStatus: 'granted',
        grantedAt: ts,
        withdrawnAt: null,
        withdrawalReason: null,
        evidenceMetadata: { source: 'load-simulation' },
      },
    ]);
    credentials.set(s.username, {
      state: {
        studentUserId: s.studentId,
        username: s.username,
        pinHashPresent: true,
        pinUpdatedAt: ts,
        pinResetRequired: false,
        failedPinAttempts: 0,
        lastFailedAt: null,
        lockedUntil: null,
      },
      pinHash: sharedPinHash,
    });
  }

  const storedPaper: StoredPaperRecord = {
    id: paperFixture.paperId,
    examId: paperFixture.examId,
    examSlug: paperFixture.examSlug,
    title: paperFixture.publicPaperBundle.paper.title,
    durationMinutes: paperFixture.durationMinutes,
    totalMarks: paperFixture.publicPaperBundle.paper.total_marks,
    isPublished: true,
    isStudentVisible: true,
    paperOrigin: 'GENERATED_MOCK',
    targetClass: paperFixture.targetClass,
  };

  const questionsWithKeys: StoredQuestionWithAnswerKey[] = paperFixture.questions.map((q) => ({
    id: q.id,
    paperId: paperFixture.paperId,
    questionNumber: q.questionNumber,
    section: q.section,
    questionText: q.questionText,
    options: { ...q.options },
    answerKeyId: `d5100000-0000-4000-d000-${String(q.questionNumber).padStart(12, '0')}`,
    answerKeyRevision: 1,
    correctOption: 'A',
    marks: q.marks,
    negativeMarks: q.negativeMarks,
    explanation: 'Synthetic explanation',
  }));

  const practiceBankItems: PracticeQuestionBankItem[] = paperFixture.questions
    .slice(0, 10)
    .map((q) => ({
      questionId: q.id,
      questionVersionId: `d5100000-0000-4000-e000-${String(q.questionNumber).padStart(12, '0')}`,
      questionNumber: q.questionNumber,
      sectionName: q.section,
      questionText: q.questionText,
      diagramUrl: null,
      options: { ...q.options },
      answerKeyId: `d5100000-0000-4000-d000-${String(q.questionNumber).padStart(12, '0')}`,
      answerKeyRevision: 1,
      correctOption: 'A',
      marks: q.marks,
      negativeMarks: q.negativeMarks,
      explanation: 'Synthetic explanation',
    }));

  const authRepo: StudentAuthRepository = {
    async consumeRateLimitTx(rlInput) {
      return mutex.runExclusive(() => {
        const nowMs = nowDate().getTime();
        const curr = rateLimits.get(rlInput.bucketKey);
        if (!curr || nowMs - curr.windowStartMs > rlInput.windowSeconds * 1000) {
          rateLimits.set(rlInput.bucketKey, { count: 1, windowStartMs: nowMs });
          return {
            allowed: true,
            remainingAttempts: Math.max(0, rlInput.maxAttempts - 1),
            retryAfterSeconds: 0,
          };
        }
        curr.count += 1;
        return {
          allowed: curr.count <= rlInput.maxAttempts,
          remainingAttempts: Math.max(0, rlInput.maxAttempts - curr.count),
          retryAfterSeconds: curr.count > rlInput.maxAttempts ? rlInput.blockSeconds : 0,
        };
      });
    },
    async setStudentCredentialsTx(input) {
      return mutex.runExclusive(() => {
        const ts = nowIso();
        const studentConsents = consents.get(input.studentUserId) ?? [];
        const guardianHasLink = studentConsents.some(
          (c) => c.guardianUserId === input.guardianUserId && c.consentStatus === 'granted'
        );
        if (!guardianHasLink) {
          throw new Error('Guardian ownership verification failed.');
        }

        let existingEntry: { state: StudentCredentialState; pinHash: string } | undefined;
        let oldKey: string | undefined;
        for (const [key, value] of credentials.entries()) {
          if (value.state.studentUserId === input.studentUserId) {
            existingEntry = value;
            oldKey = key;
            break;
          }
        }
        if (!existingEntry || !oldKey) {
          throw new Error('Student credential record not found.');
        }

        const updatedState: StudentCredentialState = {
          ...existingEntry.state,
          username: input.username,
          pinUpdatedAt: ts,
          pinResetRequired: input.pinResetRequired,
          failedPinAttempts: 0,
          lockedUntil: null,
        };
        if (oldKey !== input.username) {
          credentials.delete(oldKey);
        }
        credentials.set(input.username, {
          state: updatedState,
          pinHash: input.pinHash,
        });

        let revokedSessionCount = 0;
        for (const [hash, session] of sessionsByHash.entries()) {
          if (session.userId === input.studentUserId && !session.revokedAt) {
            sessionsByHash.set(hash, {
              ...session,
              revokedAt: ts,
              revokedReason: 'PIN_RESET',
            });
            revokedSessionCount += 1;
          }
        }

        const account = profiles.get(input.studentUserId);
        return {
          credential: updatedState,
          revokedSessionCount,
          accountStatus: account?.accountStatus,
        };
      });
    },
    async guardianUnlockStudentTx() {
      throw new Error('Not used in CBT load simulation');
    },
    async findStudentAuthBundleByUsername(username): Promise<StoredStudentAuthBundle | null> {
      const entry = credentials.get(username.trim().toLowerCase());
      if (!entry) return null;
      const account = profiles.get(entry.state.studentUserId);
      if (!account) return null;
      return {
        account,
        roles: roles.get(account.id) ?? [],
        consents: consents.get(account.id) ?? [],
        credential: entry.state,
        pinHash: entry.pinHash,
      };
    },
    async recordLoginFailureTx() {
      return { failedPinAttempts: 1, lockedUntil: null, isLocked: false };
    },
    async issueStudentSessionTx(issueInput): Promise<AuthSession> {
      return mutex.runExclusive(() => {
        const issuedAt = nowIso();
        const expiresAt = new Date(nowDate().getTime() + issueInput.ttlMinutes * 60_000).toISOString();
        const session: AuthSession = {
          id: randomUUID(),
          userId: issueInput.studentUserId,
          accountType: 'student',
          sessionKind: issueInput.sessionKind,
          tokenHash: issueInput.tokenHash,
          issuedAt,
          expiresAt,
          lastSeenAt: issuedAt,
          revokedAt: null,
          revokedReason: null,
          deviceLabel: issueInput.deviceLabel ?? null,
        };
        sessionsByHash.set(issueInput.tokenHash, session);
        return session;
      });
    },
    async validateStudentSessionByHashTx({ tokenHash }): Promise<StudentSessionBundle | null> {
      const session = sessionsByHash.get(tokenHash);
      if (!session || session.revokedAt) return null;
      if (Date.parse(nowIso()) >= Date.parse(session.expiresAt)) return null;
      const account = profiles.get(session.userId);
      if (!account) return null;
      return {
        session,
        account,
        roles: roles.get(account.id) ?? [],
        consents: consents.get(account.id) ?? [],
      };
    },
    async rotateStudentSessionTx() {
      throw new Error('Not used in CBT smoke simulation');
    },
    async revokeStudentSessionByHashTx({ tokenHash, reason }) {
      return mutex.runExclusive(() => {
        const existing = sessionsByHash.get(tokenHash);
        if (!existing) {
          return { sessionRevoked: false, alreadyExpiredOrRevoked: true };
        }
        if (existing.revokedAt || Date.parse(nowIso()) >= Date.parse(existing.expiresAt)) {
          return { sessionRevoked: false, alreadyExpiredOrRevoked: true };
        }
        sessionsByHash.set(tokenHash, {
          ...existing,
          revokedAt: nowIso(),
          revokedReason: reason ?? 'LOGOUT',
        });
        return { sessionRevoked: true, alreadyExpiredOrRevoked: false };
      });
    },
  };

  const dashboardRepo: StudentDashboardRepository = {
    async listPublishedPapersWithExams(): Promise<readonly StudentDashboardPaperRecord[]> {
      return [
        {
          id: paperFixture.paperId,
          examId: paperFixture.examId,
          examSlug: paperFixture.examSlug,
          examName: 'AISSEE',
          title: paperFixture.publicPaperBundle.paper.title,
          year: 2025,
          targetClass,
          durationMinutes: paperFixture.durationMinutes,
          totalMarks: paperFixture.publicPaperBundle.paper.total_marks,
          sections: ['Mathematics', 'Intelligence'],
          isPublished: true,
          questionCount: paperFixture.questions.length,
        },
      ];
    },
    async listInProgressAttemptsForStudent(
      studentUserId: string
    ): Promise<readonly StudentDashboardAttemptRecord[]> {
      return Array.from(attempts.values())
        .filter((a) => a.userId === studentUserId && a.status === 'IN_PROGRESS')
        .map((a) => ({
          id: a.id,
          userId: a.userId,
          paperId: a.paperId,
          status: a.status,
          startedAt: a.startedAt,
          expiresAt: a.expiresAt,
          responses: a.responses,
          lastSyncVersion: a.lastSyncVersion,
        }));
    },
  };

  const mocksRepo: StudentMocksRepository = {
    async listPublishedGeneratedMocks(): Promise<readonly PublishedGeneratedMockRecord[]> {
      return [
        {
          id: paperFixture.paperId,
          examId: paperFixture.examId,
          examSlug: paperFixture.examSlug,
          examName: 'AISSEE',
          title: paperFixture.publicPaperBundle.paper.title,
          year: 2025,
          targetClass,
          durationMinutes: paperFixture.durationMinutes,
          totalMarks: paperFixture.publicPaperBundle.paper.total_marks,
          sections: ['Mathematics', 'Intelligence'],
          languageCode: 'en',
          shuffleQuestions: true,
          shuffleOptions: true,
          negativeMarkingEnabled: false,
          paperOrigin: 'GENERATED_MOCK',
          isPublished: true,
          isStudentVisible: true,
          publishedAt: '2026-12-01T00:00:00.000Z',
          questionCount: paperFixture.questions.length,
        },
      ];
    },
    async listStudentAttemptsForPapers(
      studentUserId: string,
      paperIds: readonly string[]
    ): Promise<readonly StudentMockAttemptSummaryRecord[]> {
      const idSet = new Set(paperIds);
      return Array.from(attempts.values())
        .filter((a) => a.userId === studentUserId && idSet.has(a.paperId))
        .map((a) => ({
          id: a.id,
          userId: a.userId,
          paperId: a.paperId,
          status: a.status,
          startedAt: a.startedAt,
          expiresAt: a.expiresAt,
          submittedAt: a.submittedAt,
          evaluatedAt: a.evaluatedAt,
          responses: a.responses,
          lastSyncVersion: a.lastSyncVersion,
        }));
    },
    async listCurrentEvaluationsForAttempts(
      attemptIds: readonly string[]
    ): Promise<readonly StudentMockEvaluationSummaryRecord[]> {
      const results: StudentMockEvaluationSummaryRecord[] = [];
      for (const aid of attemptIds) {
        const ev = evaluations.get(aid);
        if (ev) {
          results.push({
            id: ev.evaluationId,
            attemptId: ev.review.attemptId,
            totalScore: ev.review.score,
            maxScore: ev.review.maxScore,
            percentage: ev.review.percentage,
            accuracy: ev.review.percentage,
            evaluatedAt: ev.evaluatedAt,
          });
        }
      }
      return results;
    },
  };

  const attemptRepo: AttemptSubmissionRepository = {
    async findPublishedPaperByIdentifier(identifier) {
      if (identifier === paperFixture.paperId || identifier === paperFixture.examSlug) {
        return storedPaper;
      }
      return null;
    },
    async findAttemptById(attemptId) {
      return attempts.get(attemptId) ?? null;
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
    async findAttemptByUserIdempotencyKey(userId, key) {
      return (
        Array.from(attempts.values()).find(
          (a) => a.userId === userId && a.submitIdempotencyKey === key
        ) ?? null
      );
    },
    async startOrResumeAttemptTx(txInput: StartOrResumeAttemptTxInput) {
      return mutex.runExclusive(() => {
        const existing = Array.from(attempts.values()).find(
          (a) =>
            a.userId === txInput.userId &&
            a.paperId === storedPaper.id &&
            (a.status === 'CREATED' || a.status === 'IN_PROGRESS')
        );
        const currentMs = nowDate().getTime();
        if (existing) {
          if (existing.expiresAt && currentMs >= Date.parse(existing.expiresAt)) {
            throw new AttemptExpiredError('Active attempt expired.');
          }
          return { resumed: true, attempt: existing };
        }
        const startedAt = new Date(currentMs).toISOString();
        const expiresAt = new Date(
          currentMs + storedPaper.durationMinutes * 60_000
        ).toISOString();
        const qOrder = questionsWithKeys.map((q) => q.id);
        const optOrders: Record<string, string[]> = {};
        for (const q of questionsWithKeys) {
          optOrders[q.id] = ['A', 'B', 'C', 'D'];
        }
        const created: StoredAttemptRecord = {
          id: txInput.attemptId,
          userId: txInput.userId,
          paperId: storedPaper.id,
          durationMinutes: storedPaper.durationMinutes,
          status: 'IN_PROGRESS',
          createdAt: startedAt,
          startedAt,
          expiresAt,
          submittedAt: null,
          evaluatedAt: null,
          submissionReason: null,
          activeSessionToken: txInput.activeSessionToken,
          submitIdempotencyKey: null,
          submitRequestHash: null,
          responses: {},
          paletteStatus: {},
          questionOrder: qOrder,
          questionOptionOrders: optOrders,
          lastSyncVersion: 0,
          score: 0,
          maxScore: storedPaper.totalMarks,
          isSubmitted: false,
          completedAt: null,
        };
        attempts.set(created.id, created);
        return { resumed: false, attempt: created };
      });
    },
    async resumeExistingAttemptTx(txInput: ResumeExistingAttemptTxInput) {
      return mutex.runExclusive(() => {
        const found = attempts.get(txInput.expectedAttemptId);
        if (!found || found.userId !== txInput.userId || found.status !== 'IN_PROGRESS') {
          throw new AttemptNotFoundError('Expected active attempt was not found.');
        }
        if (found.expiresAt && nowDate().getTime() >= Date.parse(found.expiresAt)) {
          throw new AttemptExpiredError('Active attempt expired.');
        }
        return { resumed: true, attempt: found };
      });
    },
    async syncAttemptResponsesTx(
      txInput: SyncAttemptResponsesTxInput
    ): Promise<SyncResponsesResult> {
      return mutex.runExclusive(() => {
        const curr = attempts.get(txInput.attemptId);
        if (!curr) throw new AttemptNotFoundError('Attempt not found.');
        if (curr.userId !== txInput.actorUserId) {
          throw new AttemptOwnershipError('Ownership mismatch');
        }
        if (curr.status !== 'IN_PROGRESS') {
          throw new SessionConflictError(`Cannot sync in status ${curr.status}`);
        }
        const syncedAt = nowIso();
        if (!curr.expiresAt || Date.parse(syncedAt) >= Date.parse(curr.expiresAt)) {
          throw new AttemptExpiredError('Attempt deadline has expired.');
        }
        if (curr.activeSessionToken !== txInput.sessionToken) {
          throw new SessionConflictError('Attempt session token mismatch.');
        }
        if (curr.lastSyncVersion !== txInput.expectedSyncVersion) {
          throw new SyncVersionConflictError(
            `Expected sync version ${curr.lastSyncVersion}, got ${txInput.expectedSyncVersion}`
          );
        }
        const updated: StoredAttemptRecord = {
          ...curr,
          responses: { ...txInput.responses },
          paletteStatus: { ...txInput.paletteStatus },
          lastSyncVersion: curr.lastSyncVersion + 1,
        };
        attempts.set(curr.id, updated);
        return {
          attemptId: updated.id,
          lastSyncVersion: updated.lastSyncVersion,
          syncedAt,
          expiresAt: updated.expiresAt!,
        };
      });
    },
    async listPaperQuestionsWithCurrentAnswerKeys() {
      return questionsWithKeys;
    },
    async finalizeAttemptSubmissionAndEvaluationTx(
      txInput: FinalizeAttemptEvaluationTxInput
    ): Promise<FinalizeAttemptEvaluationTxResult> {
      return mutex.runExclusive(() => {
        const curr = attempts.get(txInput.attemptId);
        if (!curr) throw new AttemptNotFoundError('Attempt not found.');
        if (curr.userId !== txInput.actorUserId) {
          throw new AttemptOwnershipError('Ownership mismatch');
        }
        if (curr.status === 'EVALUATED') {
          if (curr.submitIdempotencyKey !== txInput.idempotencyKey) {
            throw new IdempotencyConflictError('Attempt already submitted with another key.');
          }
          if (curr.submitRequestHash !== txInput.requestHash) {
            throw new IdempotencyConflictError('Idempotency key reused with mismatched payload.');
          }
          return {
            outcome: 'REPLAY_EVALUATED',
            attempt: curr,
          };
        }

        const evalTs = nowIso();
        const evaluationId = randomUUID();
        const finalResponses =
          txInput.submissionReason === 'TIME_EXPIRED'
            ? curr.responses
            : txInput.responses;
        const finalPalette =
          txInput.submissionReason === 'TIME_EXPIRED'
            ? curr.paletteStatus
            : txInput.paletteStatus;

        const finalizedAttempt: StoredAttemptRecord = {
          ...curr,
          status: 'EVALUATED',
          submittedAt: evalTs,
          evaluatedAt: evalTs,
          completedAt: evalTs,
          isSubmitted: true,
          submissionReason: txInput.submissionReason,
          submitIdempotencyKey: txInput.idempotencyKey,
          submitRequestHash: txInput.requestHash,
          responses: { ...finalResponses },
          paletteStatus: { ...finalPalette },
          score: txInput.result.totalScore,
          maxScore: txInput.result.maxScore,
        };
        attempts.set(curr.id, finalizedAttempt);
        evaluationCountsByAttemptId.set(
          curr.id,
          (evaluationCountsByAttemptId.get(curr.id) ?? 0) + 1
        );

        const timeTakenSeconds = curr.startedAt
          ? Math.max(0, Math.floor((Date.parse(evalTs) - Date.parse(curr.startedAt)) / 1000))
          : 0;

        const review: EvaluatedAttemptReview = {
          attemptId: curr.id,
          paperId: curr.paperId,
          score: txInput.result.totalScore,
          maxScore: txInput.result.maxScore,
          percentage: txInput.result.percentage,
          correctCount: txInput.result.correctCount,
          incorrectCount: txInput.result.incorrectCount,
          unansweredCount: txInput.result.unansweredCount,
          timeTakenSeconds,
          answerKey: txInput.evaluationItems.map((it) => {
            const q = questionsWithKeys.find((kq) => kq.id === it.questionId)!;
            return {
              questionId: it.questionId,
              questionNumber: q.questionNumber,
              section: q.section,
              questionText: q.questionText,
              userOption: it.selectedOption,
              correctOption: q.correctOption,
              isCorrect: it.isCorrect,
              marks: it.marksAwarded,
              explanation: q.explanation,
              displayedOptionOrder: [
                ...(curr.questionOptionOrders?.[it.questionId] ?? ['A', 'B', 'C', 'D']),
              ],
            };
          }),
        };
        evaluations.set(curr.id, {
          evaluationId,
          evaluatedAt: evalTs,
          review,
        });

        return {
          outcome: 'EVALUATED',
          attempt: finalizedAttempt,
        };
      });
    },
    async getCurrentEvaluationReview(attemptId) {
      return evaluations.get(attemptId)?.review ?? null;
    },
  };

  const practiceRepo: PracticeSessionRepository = {
    async startOrResumeSessionTx(params) {
      return mutex.runExclusive(() => {
        const existing = Array.from(practiceSessions.values()).find(
          (s) =>
            s.userId === params.studentUserId &&
            s.subjectId === params.subjectId &&
            s.status === 'IN_PROGRESS'
        );
        if (existing) {
          if (Date.parse(nowIso()) >= Date.parse(existing.expiresAt)) {
            throw new PracticeSessionExpiredError('Practice session expired.', existing.id);
          }
          return { resumed: true, session: existing };
        }
        const startedAt = nowIso();
        const expiresAt = new Date(nowDate().getTime() + 20 * 60_000).toISOString();
        const items = practiceBankItems.slice(0, params.questionCount);
        const optionOrders: Record<string, string[]> = {};
        for (const q of items) {
          optionOrders[q.questionId] = ['A', 'B', 'C', 'D'];
        }
        const created: PracticeSessionRecord = {
          id: params.newSessionId,
          userId: params.studentUserId,
          examId: paperFixture.examId,
          examSlug: params.examSlug,
          examName: 'AISSEE',
          targetClass: params.targetClass,
          subjectId: params.subjectId,
          subjectSlug: 'mathematics',
          subjectName: 'Mathematics',
          status: 'IN_PROGRESS',
          submissionReason: null,
          questionCount: items.length,
          durationMinutes: 20,
          startedAt,
          expiresAt,
          submittedAt: null,
          evaluatedAt: null,
          activeSessionToken: params.newSessionToken,
          questionOrder: items.map((q) => q.questionId),
          questionOptionOrders: optionOrders,
          responses: {},
          lastSyncVersion: 0,
          submitIdempotencyKey: null,
          submitRequestHash: null,
          totalScore: 0,
          rawScore: 0,
          maxScore: items.reduce((s, q) => s + q.marks, 0),
          percentage: 0,
          accuracy: 0,
          correctCount: 0,
          incorrectCount: 0,
          unansweredCount: items.length,
          items: items.map((q, idx) => ({
            questionId: q.questionId,
            questionVersionId: q.questionVersionId,
            position: idx + 1,
            selectedOption: null,
            answerKeyId: null,
            answerKeyRevision: null,
            status: null,
            isCorrect: null,
            marksAwarded: 0,
            maxMarks: q.marks,
          })),
        };
        practiceSessions.set(created.id, created);
        return { resumed: false, session: created };
      });
    },
    async getSessionByIdForOwner(sessionId, studentUserId) {
      const s = practiceSessions.get(sessionId);
      if (!s || s.userId !== studentUserId) return null;
      return s;
    },
    async loadPinnedPublicQuestions(sessionId) {
      const s = practiceSessions.get(sessionId);
      if (!s) return [];
      return practiceBankItems.slice(0, s.questionCount).map((q) => ({
        questionId: q.questionId,
        questionVersionId: q.questionVersionId,
        questionNumber: q.questionNumber,
        sectionName: q.sectionName,
        questionText: q.questionText,
        diagramUrl: q.diagramUrl,
        options: q.options,
        marks: q.marks,
      }));
    },
    async loadPinnedAnswerKeysForEvaluation(sessionId) {
      const s = practiceSessions.get(sessionId);
      if (!s) return [];
      return practiceBankItems.slice(0, s.questionCount);
    },
    async syncResponsesTx(params) {
      return mutex.runExclusive(() => {
        const curr = practiceSessions.get(params.sessionId);
        if (!curr || curr.userId !== params.studentUserId) {
          throw new PracticeSessionNotFoundError('Practice session not found.');
        }
        if (curr.status !== 'IN_PROGRESS') {
          throw new PracticeSessionConflictError('Practice session is not IN_PROGRESS.');
        }
        const syncedAt = nowIso();
        if (Date.parse(syncedAt) >= Date.parse(curr.expiresAt)) {
          throw new PracticeSessionExpiredError('Practice session expired.', curr.id);
        }
        if (curr.activeSessionToken !== params.sessionToken) {
          throw new PracticeSessionConflictError('Practice session token mismatch.');
        }
        if (curr.lastSyncVersion !== params.expectedSyncVersion) {
          throw new PracticeSessionConflictError('Practice sync version mismatch.');
        }
        const next: PracticeSessionRecord = {
          ...curr,
          responses: { ...params.responses },
          lastSyncVersion: curr.lastSyncVersion + 1,
        };
        practiceSessions.set(curr.id, next);
        return {
          sessionId: curr.id,
          lastSyncVersion: next.lastSyncVersion,
          syncedAt,
          expiresAt: curr.expiresAt,
        };
      });
    },
    async finalizeEvaluationTx(params) {
      return mutex.runExclusive(() => {
        const curr = practiceSessions.get(params.sessionId);
        if (!curr || curr.userId !== params.actorUserId) {
          throw new PracticeSessionNotFoundError('Practice session not found.');
        }
        if (curr.status === 'EVALUATED') {
          return { outcome: 'IDEMPOTENT_REPLAY', session: curr };
        }
        const evalTs = nowIso();
        const evaluated: PracticeSessionRecord = {
          ...curr,
          status: 'EVALUATED',
          submissionReason: params.submissionReason,
          submittedAt: evalTs,
          evaluatedAt: evalTs,
          submitIdempotencyKey: params.idempotencyKey,
          submitRequestHash: params.requestHash,
          responses:
            params.submissionReason === 'TIME_EXPIRED' ? curr.responses : { ...params.responses },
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
        practiceSessions.set(curr.id, evaluated);
        return { outcome: 'EVALUATED', session: evaluated };
      });
    },
  };

  return {
    cohort,
    paperFixture,
    studentAuthService: new StudentAuthService(authRepo, {
      provisionalOnboardingEnabled: true,
      nowProvider: nowIso,
    }),
    studentDashboardService: new StudentDashboardService(dashboardRepo),
    studentMocksService: new StudentMocksService(mocksRepo),
    attemptSubmissionService: new AttemptSubmissionService(attemptRepo, { now: nowDate }),
    practiceSessionService: new StudentPracticeSessionService(practiceRepo, nowDate),
    studentResultsService: {
      async getAttemptResultDetail(student: { readonly id: string }, attemptId: string) {
        const attempt = attempts.get(attemptId);
        if (!attempt) {
          throw new AttemptNotFoundError(`Attempt ${attemptId} not found.`);
        }
        if (attempt.userId !== student.id) {
          throw new AttemptOwnershipError('Attempt ownership mismatch.');
        }
        const evaluation = evaluations.get(attemptId);
        if (!evaluation) {
          throw new AttemptNotFoundError(`Evaluated result for ${attemptId} not found.`);
        }
        return evaluation.review;
      },
    },
    advanceClockSeconds(seconds: number) {
      clockOffsetMs += seconds * 1000;
    },
    forceAttemptExpiry(attemptId: string) {
      const a = attempts.get(attemptId);
      if (a) {
        attempts.set(attemptId, {
          ...a,
          expiresAt: new Date(nowDate().getTime() - 1000).toISOString(),
        });
      }
    },
    inspectInvariants() {
      const activeByPair = new Map<string, number>();
      let duplicateActiveAttempts = 0;
      const persistedResponsesByAttemptId: Record<string, Record<string, string>> = {};
      const submissionReasonByAttemptId: Record<string, string | null> = {};
      for (const a of attempts.values()) {
        persistedResponsesByAttemptId[a.id] = { ...a.responses };
        submissionReasonByAttemptId[a.id] = a.submissionReason;
        if (a.status === 'CREATED' || a.status === 'IN_PROGRESS') {
          const key = `${a.userId}:${a.paperId}`;
          const count = (activeByPair.get(key) ?? 0) + 1;
          activeByPair.set(key, count);
          if (count > 1) duplicateActiveAttempts += 1;
        }
      }
      let duplicateEvaluations = 0;
      for (const count of evaluationCountsByAttemptId.values()) {
        if (count > 1) duplicateEvaluations += count - 1;
      }
      let practiceRowsStoredInAttempts = 0;
      for (const pId of practiceSessions.keys()) {
        if (attempts.has(pId)) practiceRowsStoredInAttempts += 1;
      }
      return {
        duplicateActiveAttempts,
        duplicateEvaluations,
        totalFormalAttempts: attempts.size,
        totalEvaluations: evaluations.size,
        totalPracticeSessions: practiceSessions.size,
        practiceRowsStoredInAttempts,
        persistedResponsesByAttemptId,
        submissionReasonByAttemptId,
      };
    },
  };
}
