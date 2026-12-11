import type { EvaluatedAttemptReview } from '@/src/application/dto/exam';
import type { StudentPrincipalDto } from '@/src/application/dto/studentAuth';
import type {
  StudentHistoricalComparisonEntryDto,
  StudentResultAttemptSummaryDto,
  StudentResultDetailDto,
  StudentResultsHistoryDto,
} from '@/src/application/dto/studentResults';
import {
  AttemptNotFoundError,
  InvalidSubmissionInputError,
} from '@/src/application/services/attemptSubmissionService';
import { StudentAuthForbiddenError } from '@/src/application/services/studentAuthService';
import type { SectionScoreSummary } from '@/src/domain/assessment';
import { AttemptOwnershipError, type AttemptStatus, type SubmissionReason } from '@/src/domain/attempts';

export class AttemptNotEvaluatedError extends Error {
  constructor(message = 'This attempt has not been evaluated yet.') {
    super(message);
    this.name = 'AttemptNotEvaluatedError';
  }
}

export interface PersistedEvaluatedAttemptRecord {
  readonly attemptId: string;
  readonly userId: string | null;
  readonly paperId: string;
  readonly paperTitle: string;
  readonly paperYear: number;
  readonly targetClass: number;
  readonly examId: string;
  readonly examSlug: string | null;
  readonly examName: string | null;
  readonly status: AttemptStatus;
  readonly submissionReason: SubmissionReason | null;
  readonly startedAt: string | null;
  readonly submittedAt: string | null;
  readonly evaluatedAt: string | null;
  readonly evaluationId: string | null;
  readonly evaluationRevision: number | null;
  readonly evaluationReason: string | null;
  readonly scoringAlgorithmVersion: string | null;
  readonly totalScore: number | null;
  readonly rawScore: number | null;
  readonly maxScore: number | null;
  readonly percentage: number | null;
  readonly accuracy: number | null;
  readonly correctCount: number | null;
  readonly incorrectCount: number | null;
  readonly unansweredCount: number | null;
  readonly sectionBreakdown: readonly SectionScoreSummary[];
}

export interface StudentResultsRepository {
  listEvaluatedAttemptsForStudent(
    studentUserId: string
  ): Promise<readonly PersistedEvaluatedAttemptRecord[]>;

  findAttemptResultRecord(attemptId: string): Promise<PersistedEvaluatedAttemptRecord | null>;

  listEvaluatedAttemptsForStudentPaper(
    studentUserId: string,
    paperId: string
  ): Promise<readonly PersistedEvaluatedAttemptRecord[]>;

  getCurrentEvaluationReviewForUser(
    attemptId: string,
    actorUserId: string
  ): Promise<EvaluatedAttemptReview | null>;
}

export interface StudentResultsFilter {
  readonly examSlug?: string;
  readonly paperId?: string;
}

function roundTwo(value: number): number {
  return Math.round(value * 100) / 100;
}

function computeTimeTakenSeconds(startedAt: string | null, submittedAt: string | null): number {
  const startMs = startedAt ? Date.parse(startedAt) : Number.NaN;
  const submitMs = submittedAt ? Date.parse(submittedAt) : Number.NaN;
  if (!Number.isFinite(startMs) || !Number.isFinite(submitMs) || submitMs < startMs) {
    return 0;
  }
  return Math.floor((submitMs - startMs) / 1000);
}

function sortChronologicalAsc(
  records: readonly PersistedEvaluatedAttemptRecord[]
): PersistedEvaluatedAttemptRecord[] {
  return [...records].sort((a, b) => {
    const aMs = Date.parse(a.submittedAt ?? a.evaluatedAt ?? a.startedAt ?? '') || 0;
    const bMs = Date.parse(b.submittedAt ?? b.evaluatedAt ?? b.startedAt ?? '') || 0;
    if (aMs !== bMs) return aMs - bMs;
    return a.attemptId.localeCompare(b.attemptId);
  });
}

function assertActiveStudentPrincipal(student: StudentPrincipalDto): void {
  if (student.accountType !== 'student' || !student.roles.includes('student')) {
    throw new StudentAuthForbiddenError('Student role assignment is required.');
  }
  if (student.accountStatus !== 'active') {
    throw new StudentAuthForbiddenError(
      `Student account is not active (status: "${student.accountStatus}").`
    );
  }
}

function isEvaluatedRecord(record: PersistedEvaluatedAttemptRecord): boolean {
  return (
    record.status === 'EVALUATED' &&
    record.evaluationId !== null &&
    record.totalScore !== null &&
    record.maxScore !== null &&
    record.percentage !== null &&
    record.accuracy !== null &&
    record.evaluationRevision !== null
  );
}

export class StudentResultsService {
  constructor(private readonly repo: StudentResultsRepository) {}

  async getResultsHistory(
    student: StudentPrincipalDto,
    filter: StudentResultsFilter = {}
  ): Promise<StudentResultsHistoryDto> {
    assertActiveStudentPrincipal(student);

    const allRecords = await this.repo.listEvaluatedAttemptsForStudent(student.id);
    const ownedEvaluated = allRecords.filter(
      (record) => record.userId === student.id && isEvaluatedRecord(record)
    );

    const normalizedExamSlug = filter.examSlug?.trim().toLowerCase() ?? '';
    const normalizedPaperId = filter.paperId?.trim() ?? '';

    const filtered = ownedEvaluated.filter((record) => {
      if (normalizedExamSlug && (record.examSlug ?? '').toLowerCase() !== normalizedExamSlug) {
        return false;
      }
      if (normalizedPaperId && record.paperId !== normalizedPaperId) {
        return false;
      }
      return true;
    });

    // Compute per-paper percentage delta chronologically before sorting newest-first.
    const deltaByAttemptId = new Map<string, number | null>();
    const chronologicalAll = sortChronologicalAsc(ownedEvaluated);
    const lastPctByPaper = new Map<string, number>();
    for (const rec of chronologicalAll) {
      const prevPct = lastPctByPaper.get(rec.paperId);
      const pct = rec.percentage ?? 0;
      deltaByAttemptId.set(
        rec.attemptId,
        prevPct !== undefined ? roundTwo(pct - prevPct) : null
      );
      lastPctByPaper.set(rec.paperId, pct);
    }

    const sortedNewestFirst = sortChronologicalAsc(filtered).reverse();
    const attempts: StudentResultAttemptSummaryDto[] = sortedNewestFirst.map((rec) => ({
      attemptId: rec.attemptId,
      paperId: rec.paperId,
      paperTitle: rec.paperTitle,
      paperYear: rec.paperYear,
      targetClass: rec.targetClass,
      examSlug: rec.examSlug,
      examName: rec.examName,
      submissionReason: rec.submissionReason,
      startedAt: rec.startedAt,
      submittedAt: rec.submittedAt,
      evaluatedAt: rec.evaluatedAt,
      timeTakenSeconds: computeTimeTakenSeconds(rec.startedAt, rec.submittedAt),
      totalScore: rec.totalScore ?? 0,
      maxScore: rec.maxScore ?? 0,
      percentage: rec.percentage ?? 0,
      accuracy: rec.accuracy ?? 0,
      correctCount: rec.correctCount,
      incorrectCount: rec.incorrectCount,
      unansweredCount: rec.unansweredCount,
      evaluationRevision: rec.evaluationRevision ?? 1,
      percentageDeltaFromPrevious: deltaByAttemptId.get(rec.attemptId) ?? null,
    }));

    const total = attempts.length;
    const averagePercentage =
      total > 0
        ? roundTwo(attempts.reduce((sum, a) => sum + a.percentage, 0) / total)
        : 0;
    const averageAccuracy =
      total > 0
        ? roundTwo(attempts.reduce((sum, a) => sum + a.accuracy, 0) / total)
        : 0;
    const bestPercentage =
      total > 0 ? Math.max(...attempts.map((a) => a.percentage)) : 0;

    return {
      profile: {
        id: student.id,
        displayName: student.displayName,
        targetClass: student.targetClass,
      },
      summary: {
        totalEvaluatedAttempts: total,
        averagePercentage,
        averageAccuracy,
        bestPercentage,
      },
      attempts,
    };
  }

  async getAttemptResultDetail(
    student: StudentPrincipalDto,
    attemptId: string
  ): Promise<StudentResultDetailDto> {
    assertActiveStudentPrincipal(student);

    const normalizedAttemptId = attemptId?.trim();
    if (!normalizedAttemptId) {
      throw new InvalidSubmissionInputError('attemptId is required.');
    }

    const record = await this.repo.findAttemptResultRecord(normalizedAttemptId);
    if (!record) {
      throw new AttemptNotFoundError(`Evaluated attempt "${normalizedAttemptId}" was not found.`);
    }

    if (record.userId !== student.id) {
      throw new AttemptOwnershipError('You do not have permission to view this attempt result.');
    }

    if (!isEvaluatedRecord(record)) {
      throw new AttemptNotEvaluatedError('This attempt has not been evaluated yet.');
    }

    const [samePaperAttempts, review] = await Promise.all([
      this.repo.listEvaluatedAttemptsForStudentPaper(student.id, record.paperId),
      this.repo.getCurrentEvaluationReviewForUser(record.attemptId, student.id),
    ]);

    const paperHistoryAsc = sortChronologicalAsc(
      samePaperAttempts.filter((a) => a.userId === student.id && isEvaluatedRecord(a))
    );

    const currentIndex = paperHistoryAsc.findIndex((a) => a.attemptId === record.attemptId);
    const attemptNumber = currentIndex >= 0 ? currentIndex + 1 : 1;
    const previousRecord = currentIndex > 0 ? paperHistoryAsc[currentIndex - 1]! : null;
    const bestPercentage =
      paperHistoryAsc.length > 0
        ? Math.max(...paperHistoryAsc.map((a) => a.percentage ?? 0))
        : (record.percentage ?? 0);

    const comparisonEntries: StudentHistoricalComparisonEntryDto[] = paperHistoryAsc
      .map((entry, idx) => ({
        attemptId: entry.attemptId,
        attemptNumber: idx + 1,
        submittedAt: entry.submittedAt,
        totalScore: entry.totalScore ?? 0,
        maxScore: entry.maxScore ?? 0,
        percentage: entry.percentage ?? 0,
        accuracy: entry.accuracy ?? 0,
        timeTakenSeconds: computeTimeTakenSeconds(entry.startedAt, entry.submittedAt),
        isCurrent: entry.attemptId === record.attemptId,
      }))
      .reverse();

    const answerReview = review?.answerKey ?? [];

    return {
      attemptId: record.attemptId,
      paperId: record.paperId,
      paperTitle: record.paperTitle,
      paperYear: record.paperYear,
      targetClass: record.targetClass,
      examSlug: record.examSlug,
      examName: record.examName,
      submissionReason: record.submissionReason,
      startedAt: record.startedAt,
      submittedAt: record.submittedAt,
      evaluatedAt: record.evaluatedAt,
      timeTakenSeconds: computeTimeTakenSeconds(record.startedAt, record.submittedAt),
      evaluationId: record.evaluationId!,
      evaluationRevision: record.evaluationRevision!,
      evaluationReason: record.evaluationReason ?? 'INITIAL_SUBMISSION',
      scoringAlgorithmVersion: record.scoringAlgorithmVersion ?? 'assessment-v1',
      totalScore: record.totalScore!,
      rawScore: record.rawScore ?? record.totalScore!,
      maxScore: record.maxScore!,
      percentage: record.percentage!,
      accuracy: record.accuracy!,
      correctCount: record.correctCount,
      incorrectCount: record.incorrectCount,
      unansweredCount: record.unansweredCount,
      sectionBreakdown: record.sectionBreakdown,
      historicalComparison: {
        attemptNumber,
        totalAttemptsOnPaper: Math.max(1, paperHistoryAsc.length),
        bestPercentage,
        previousScore: previousRecord?.totalScore ?? null,
        previousPercentage: previousRecord?.percentage ?? null,
        percentageDelta:
          previousRecord && previousRecord.percentage !== null
            ? roundTwo((record.percentage ?? 0) - previousRecord.percentage)
            : null,
        attempts: comparisonEntries,
      },
      answerReviewAvailable: answerReview.length > 0,
      answerReview,
    };
  }
}
