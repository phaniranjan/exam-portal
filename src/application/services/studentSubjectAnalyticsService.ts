import type { StudentPrincipalDto } from '@/src/application/dto/studentAuth';
import type {
  StudentSubjectAnalyticsDto,
  StudentSubjectPerformanceDto,
  StudentSubjectTrendPointDto,
  SubjectAttemptPerformanceSnapshotDto,
  SubjectTrendItemDto,
  WeakSubjectIndicatorDto,
  WeakSubjectStatus,
  WeakSubjectThresholdsDto,
} from '@/src/application/dto/studentSubjectAnalytics';
import { StudentAuthForbiddenError } from '@/src/application/services/studentAuthService';
import type { AttemptStatus } from '@/src/domain/attempts';

export const WEAK_SUBJECT_THRESHOLDS: WeakSubjectThresholdsDto = {
  minCompletedAttempts: 2,
  minAnsweredQuestions: 5,
  accuracyThreshold: 60,
  scorePercentageThreshold: 50,
};

export const DEFAULT_TREND_LIMIT = 20;
export const MAX_TREND_LIMIT = 50;

export class InvalidStudentSubjectAnalyticsFilterError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidStudentSubjectAnalyticsFilterError';
  }
}

export interface StudentSubjectAnalyticsFilterInput {
  readonly examSlug?: string;
  readonly targetClass?: 6 | 9;
  readonly fromDate?: string;
  readonly toDate?: string;
  readonly trendLimit?: number;
}

export interface StudentSubjectAnalyticsRepoQuery {
  readonly studentUserId: string;
  readonly examSlug: string | null;
  readonly targetClass: 6 | 9 | null;
  readonly fromDateIso: string | null;
  readonly toDateIso: string | null;
  readonly trendLimit: number;
}

export interface StudentSubjectAnalyticsAggregationResult {
  readonly totalCompletedAttempts: number;
  readonly weakSubjects: readonly WeakSubjectIndicatorDto[];
  readonly subjects: readonly StudentSubjectPerformanceDto[];
  readonly trend: readonly StudentSubjectTrendPointDto[];
}

export interface StudentSubjectAnalyticsRepository {
  getSubjectAnalytics(
    query: StudentSubjectAnalyticsRepoQuery
  ): Promise<StudentSubjectAnalyticsAggregationResult>;
}

export interface SubjectAnalyticsItemInput {
  readonly subjectId: string;
  readonly subjectSlug: string;
  readonly subjectName: string;
  readonly displayOrder: number;
  readonly status: 'correct' | 'incorrect' | 'unanswered';
  readonly marksAwarded: number;
  readonly maxMarks: number;
}

export interface SubjectAnalyticsAttemptInput {
  readonly attemptId: string;
  readonly userId: string | null;
  readonly paperId: string;
  readonly paperTitle: string;
  readonly examSlug: string | null;
  readonly examName: string | null;
  readonly targetClass: number;
  readonly status: AttemptStatus;
  readonly submittedAt: string | null;
  readonly evaluation: {
    readonly evaluationRevision: number;
    readonly isCurrent: boolean;
    readonly evaluatedAt: string;
    readonly items: readonly SubjectAnalyticsItemInput[];
  } | null;
}

const EXAM_SLUG_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/i;
const DATE_ONLY_REGEX = /^\d{4}-\d{2}-\d{2}$/;

function roundTwo(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round(value * 100) / 100;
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

function parseDateBoundary(raw: string | undefined, bound: 'start' | 'end'): {
  normalizedLabel: string | null;
  boundaryIso: string | null;
} {
  const trimmed = raw?.trim() ?? '';
  if (!trimmed) {
    return { normalizedLabel: null, boundaryIso: null };
  }

  if (DATE_ONLY_REGEX.test(trimmed)) {
    const iso =
      bound === 'start'
        ? `${trimmed}T00:00:00.000Z`
        : `${trimmed}T23:59:59.999Z`;
    const parsedMs = Date.parse(iso);
    if (!Number.isFinite(parsedMs) || new Date(parsedMs).toISOString().slice(0, 10) !== trimmed) {
      throw new InvalidStudentSubjectAnalyticsFilterError(`Invalid calendar date "${trimmed}".`);
    }
    return { normalizedLabel: trimmed, boundaryIso: iso };
  }

  const parsedMs = Date.parse(trimmed);
  if (!Number.isFinite(parsedMs)) {
    throw new InvalidStudentSubjectAnalyticsFilterError(`Invalid date filter "${trimmed}".`);
  }
  const iso = new Date(parsedMs).toISOString();
  return { normalizedLabel: iso, boundaryIso: iso };
}

function normalizeFilters(
  rawFilters: StudentSubjectAnalyticsFilterInput | undefined,
  studentTargetClass: 6 | 9 | null
): {
  readonly examSlug: string | null;
  readonly targetClass: 6 | 9 | null;
  readonly fromDateLabel: string | null;
  readonly toDateLabel: string | null;
  readonly fromDateIso: string | null;
  readonly toDateIso: string | null;
  readonly trendLimit: number;
} {
  const requestedClass = rawFilters?.targetClass ?? null;
  if (requestedClass !== null && requestedClass !== 6 && requestedClass !== 9) {
    throw new InvalidStudentSubjectAnalyticsFilterError('targetClass filter must be 6 or 9.');
  }

  if (
    studentTargetClass !== null &&
    requestedClass !== null &&
    requestedClass !== studentTargetClass
  ) {
    throw new StudentAuthForbiddenError(
      `Students registered for Class ${studentTargetClass} cannot access Class ${requestedClass} analytics.`
    );
  }

  const trimmedSlug = rawFilters?.examSlug?.trim() ?? '';
  let examSlug: string | null = null;
  if (trimmedSlug.length > 0) {
    if (!EXAM_SLUG_REGEX.test(trimmedSlug)) {
      throw new InvalidStudentSubjectAnalyticsFilterError('examSlug contains invalid characters.');
    }
    examSlug = trimmedSlug.toLowerCase();
  }

  const fromParsed = parseDateBoundary(rawFilters?.fromDate, 'start');
  const toParsed = parseDateBoundary(rawFilters?.toDate, 'end');

  if (
    fromParsed.boundaryIso !== null &&
    toParsed.boundaryIso !== null &&
    Date.parse(fromParsed.boundaryIso) > Date.parse(toParsed.boundaryIso)
  ) {
    throw new InvalidStudentSubjectAnalyticsFilterError(
      'fromDate must not be after toDate.'
    );
  }

  const trendLimit = rawFilters?.trendLimit ?? DEFAULT_TREND_LIMIT;
  if (!Number.isInteger(trendLimit) || trendLimit < 1 || trendLimit > MAX_TREND_LIMIT) {
    throw new InvalidStudentSubjectAnalyticsFilterError(
      `trendLimit must be an integer between 1 and ${MAX_TREND_LIMIT}.`
    );
  }

  return {
    examSlug,
    targetClass: studentTargetClass ?? requestedClass,
    fromDateLabel: fromParsed.normalizedLabel,
    toDateLabel: toParsed.normalizedLabel,
    fromDateIso: fromParsed.boundaryIso,
    toDateIso: toParsed.boundaryIso,
    trendLimit,
  };
}

/**
 * Deterministic weak-subject classification shared across DB hydration and pure unit logic.
 * Never flags a subject with insufficient completed attempts or answered questions.
 */
export function evaluateWeakSubjectStatus(metrics: {
  subjectId?: string;
  completedAttemptsCount: number;
  totalQuestions: number;
  answeredQuestions: number;
  accuracyPercentage: number;
  averageScorePercentage: number;
}): {
  status: WeakSubjectStatus;
  isWeak: boolean;
  reason: string | null;
} {
  if (
    metrics.subjectId === 'legacy:unattributed' ||
    metrics.totalQuestions <= 0 ||
    metrics.completedAttemptsCount < WEAK_SUBJECT_THRESHOLDS.minCompletedAttempts ||
    metrics.answeredQuestions < WEAK_SUBJECT_THRESHOLDS.minAnsweredQuestions
  ) {
    return {
      status: 'insufficient_data',
      isWeak: false,
      reason: null,
    };
  }

  const lowAccuracy = metrics.accuracyPercentage < WEAK_SUBJECT_THRESHOLDS.accuracyThreshold;
  const lowScore = metrics.averageScorePercentage < WEAK_SUBJECT_THRESHOLDS.scorePercentageThreshold;

  if (lowAccuracy && lowScore) {
    return {
      status: 'needs_improvement',
      isWeak: true,
      reason: `Accuracy (${metrics.accuracyPercentage}%) and average score (${metrics.averageScorePercentage}%) are below targets (${WEAK_SUBJECT_THRESHOLDS.accuracyThreshold}% / ${WEAK_SUBJECT_THRESHOLDS.scorePercentageThreshold}%).`,
    };
  }
  if (lowAccuracy) {
    return {
      status: 'needs_improvement',
      isWeak: true,
      reason: `Accuracy (${metrics.accuracyPercentage}%) is below ${WEAK_SUBJECT_THRESHOLDS.accuracyThreshold}%.`,
    };
  }
  if (lowScore) {
    return {
      status: 'needs_improvement',
      isWeak: true,
      reason: `Average score (${metrics.averageScorePercentage}%) is below ${WEAK_SUBJECT_THRESHOLDS.scorePercentageThreshold}%.`,
    };
  }

  return {
    status: 'on_track',
    isWeak: false,
    reason: null,
  };
}

/**
 * Pure reference aggregation mirroring PostgreSQL `get_student_subject_analytics_summary()`
 * and `get_student_subject_trends()` for unit and route testing.
 */
export function aggregateStudentSubjectAnalytics(
  records: readonly SubjectAnalyticsAttemptInput[],
  query: StudentSubjectAnalyticsRepoQuery
): StudentSubjectAnalyticsAggregationResult {
  const fromMs = query.fromDateIso ? Date.parse(query.fromDateIso) : null;
  const toMs = query.toDateIso ? Date.parse(query.toDateIso) : null;

  const dedupedByAttemptId = new Map<string, SubjectAnalyticsAttemptInput>();

  for (const rec of records) {
    if (rec.userId !== query.studentUserId) continue;
    if (rec.status !== 'EVALUATED' || !rec.evaluation?.isCurrent) continue;
    if (
      query.examSlug !== null &&
      (rec.examSlug ?? '').toLowerCase() !== query.examSlug
    ) {
      continue;
    }
    if (query.targetClass !== null && rec.targetClass !== query.targetClass) {
      continue;
    }

    const completedIso = rec.submittedAt ?? rec.evaluation.evaluatedAt;
    const completedMs = Date.parse(completedIso);
    if (fromMs !== null && (!Number.isFinite(completedMs) || completedMs < fromMs)) continue;
    if (toMs !== null && (!Number.isFinite(completedMs) || completedMs > toMs)) continue;

    const existing = dedupedByAttemptId.get(rec.attemptId);
    if (
      !existing ||
      rec.evaluation.evaluationRevision > (existing.evaluation?.evaluationRevision ?? 0)
    ) {
      dedupedByAttemptId.set(rec.attemptId, rec);
    }
  }

  const chronologicalAttempts = Array.from(dedupedByAttemptId.values()).sort((a, b) => {
    const aMs = Date.parse(a.submittedAt ?? a.evaluation!.evaluatedAt) || 0;
    const bMs = Date.parse(b.submittedAt ?? b.evaluation!.evaluatedAt) || 0;
    if (aMs !== bMs) return aMs - bMs;
    return a.attemptId.localeCompare(b.attemptId);
  });

  const totalCompletedAttempts = chronologicalAttempts.length;
  if (totalCompletedAttempts === 0) {
    return {
      totalCompletedAttempts: 0,
      weakSubjects: [],
      subjects: [],
      trend: [],
    };
  }

  interface AttemptSubjectEntry {
    readonly attemptId: string;
    readonly paperId: string;
    readonly paperTitle: string;
    readonly submittedAt: string | null;
    readonly evaluatedAt: string;
    readonly subjectId: string;
    readonly subjectSlug: string;
    readonly subjectName: string;
    readonly displayOrder: number;
    readonly questionCount: number;
    readonly answeredCount: number;
    readonly correctCount: number;
    readonly incorrectCount: number;
    readonly unansweredCount: number;
    readonly marksObtained: number;
    readonly totalMarksAvailable: number;
    readonly scorePercentage: number;
    readonly accuracyPercentage: number;
  }

  const allTrendPoints: StudentSubjectTrendPointDto[] = [];
  const subjectBuckets = new Map<
    string,
    {
      subjectId: string;
      subjectSlug: string;
      subjectName: string;
      displayOrder: number;
      entries: AttemptSubjectEntry[];
    }
  >();

  for (const att of chronologicalAttempts) {
    const items = att.evaluation!.items;
    if (items.length === 0) continue;

    const perAttemptSubject = new Map<
      string,
      {
        subjectId: string;
        subjectSlug: string;
        subjectName: string;
        displayOrder: number;
        questionCount: number;
        correctCount: number;
        incorrectCount: number;
        unansweredCount: number;
        marksObtained: number;
        totalMarksAvailable: number;
      }
    >();

    for (const item of items) {
      let bucket = perAttemptSubject.get(item.subjectId);
      if (!bucket) {
        bucket = {
          subjectId: item.subjectId,
          subjectSlug: item.subjectSlug,
          subjectName: item.subjectName,
          displayOrder: item.displayOrder,
          questionCount: 0,
          correctCount: 0,
          incorrectCount: 0,
          unansweredCount: 0,
          marksObtained: 0,
          totalMarksAvailable: 0,
        };
        perAttemptSubject.set(item.subjectId, bucket);
      }

      bucket.questionCount += 1;
      if (item.status === 'correct') bucket.correctCount += 1;
      else if (item.status === 'incorrect') bucket.incorrectCount += 1;
      else bucket.unansweredCount += 1;

      bucket.marksObtained += item.marksAwarded;
      bucket.totalMarksAvailable += item.maxMarks;
    }

    const sortedAttemptSubjects = Array.from(perAttemptSubject.values()).sort((a, b) => {
      if (a.displayOrder !== b.displayOrder) return a.displayOrder - b.displayOrder;
      return a.subjectName.localeCompare(b.subjectName);
    });

    const trendSubjects: SubjectTrendItemDto[] = [];

    for (const row of sortedAttemptSubjects) {
      const answeredCount = row.correctCount + row.incorrectCount;
      const marksObtained = roundTwo(row.marksObtained);
      const totalMarksAvailable = roundTwo(row.totalMarksAvailable);
      const scorePercentage =
        totalMarksAvailable > 0 ? roundTwo((marksObtained / totalMarksAvailable) * 100) : 0;
      const accuracyPercentage =
        answeredCount > 0 ? roundTwo((row.correctCount / answeredCount) * 100) : 0;

      trendSubjects.push({
        subjectId: row.subjectId,
        subjectSlug: row.subjectSlug,
        subjectName: row.subjectName,
        displayOrder: row.displayOrder,
        marksObtained,
        totalMarksAvailable,
        scorePercentage,
        accuracyPercentage,
        questionCount: row.questionCount,
        correctCount: row.correctCount,
        incorrectCount: row.incorrectCount,
        unansweredCount: row.unansweredCount,
      });

      let overallBucket = subjectBuckets.get(row.subjectId);
      if (!overallBucket) {
        overallBucket = {
          subjectId: row.subjectId,
          subjectSlug: row.subjectSlug,
          subjectName: row.subjectName,
          displayOrder: row.displayOrder,
          entries: [],
        };
        subjectBuckets.set(row.subjectId, overallBucket);
      }

      overallBucket.entries.push({
        attemptId: att.attemptId,
        paperId: att.paperId,
        paperTitle: att.paperTitle,
        submittedAt: att.submittedAt,
        evaluatedAt: att.evaluation!.evaluatedAt,
        subjectId: row.subjectId,
        subjectSlug: row.subjectSlug,
        subjectName: row.subjectName,
        displayOrder: row.displayOrder,
        questionCount: row.questionCount,
        answeredCount,
        correctCount: row.correctCount,
        incorrectCount: row.incorrectCount,
        unansweredCount: row.unansweredCount,
        marksObtained,
        totalMarksAvailable,
        scorePercentage,
        accuracyPercentage,
      });
    }

    allTrendPoints.push({
      attemptId: att.attemptId,
      paperId: att.paperId,
      paperTitle: att.paperTitle,
      examSlug: att.examSlug,
      examName: att.examName,
      targetClass: att.targetClass,
      completedAt: att.submittedAt ?? att.evaluation!.evaluatedAt,
      subjects: trendSubjects,
    });
  }

  const subjects: StudentSubjectPerformanceDto[] = [];
  const weakSubjects: WeakSubjectIndicatorDto[] = [];

  const sortedOverallBuckets = Array.from(subjectBuckets.values()).sort((a, b) => {
    if (a.displayOrder !== b.displayOrder) return a.displayOrder - b.displayOrder;
    return a.subjectName.localeCompare(b.subjectName);
  });

  for (const bucket of sortedOverallBuckets) {
    const entries = bucket.entries;
    const completedAttemptsCount = entries.length;
    let totalQuestions = 0;
    let answeredQuestions = 0;
    let correctCount = 0;
    let incorrectCount = 0;
    let unansweredCount = 0;
    let totalMarksAvailable = 0;
    let marksObtained = 0;
    let scorePercentageSum = 0;

    for (const entry of entries) {
      totalQuestions += entry.questionCount;
      answeredQuestions += entry.answeredCount;
      correctCount += entry.correctCount;
      incorrectCount += entry.incorrectCount;
      unansweredCount += entry.unansweredCount;
      totalMarksAvailable += entry.totalMarksAvailable;
      marksObtained += entry.marksObtained;
      scorePercentageSum += entry.scorePercentage;
    }

    const accuracyPercentage =
      answeredQuestions > 0 ? roundTwo((correctCount / answeredQuestions) * 100) : 0;
    const averageScorePercentage =
      completedAttemptsCount > 0 ? roundTwo(scorePercentageSum / completedAttemptsCount) : 0;

    const latestEntry = entries[entries.length - 1] ?? null;
    const bestEntry = [...entries].sort((a, b) => {
      if (b.scorePercentage !== a.scorePercentage) {
        return b.scorePercentage - a.scorePercentage;
      }
      if (b.accuracyPercentage !== a.accuracyPercentage) {
        return b.accuracyPercentage - a.accuracyPercentage;
      }
      if (b.marksObtained !== a.marksObtained) {
        return b.marksObtained - a.marksObtained;
      }
      const bMs = Date.parse(b.submittedAt ?? b.evaluatedAt) || 0;
      const aMs = Date.parse(a.submittedAt ?? a.evaluatedAt) || 0;
      return bMs - aMs;
    })[0] ?? null;

    const toSnap = (
      entry: AttemptSubjectEntry | null
    ): SubjectAttemptPerformanceSnapshotDto | null =>
      entry
        ? {
            attemptId: entry.attemptId,
            paperId: entry.paperId,
            paperTitle: entry.paperTitle,
            submittedAt: entry.submittedAt,
            evaluatedAt: entry.evaluatedAt,
            marksObtained: entry.marksObtained,
            totalMarksAvailable: entry.totalMarksAvailable,
            scorePercentage: entry.scorePercentage,
            accuracyPercentage: entry.accuracyPercentage,
          }
        : null;

    const weakAssessment = evaluateWeakSubjectStatus({
      subjectId: bucket.subjectId,
      completedAttemptsCount,
      totalQuestions,
      answeredQuestions,
      accuracyPercentage,
      averageScorePercentage,
    });

    subjects.push({
      subjectId: bucket.subjectId,
      subjectSlug: bucket.subjectSlug,
      subjectName: bucket.subjectName,
      displayOrder: bucket.displayOrder,
      completedAttemptsCount,
      totalQuestions,
      answeredQuestions,
      correctCount,
      incorrectCount,
      unansweredCount,
      totalMarksAvailable: roundTwo(totalMarksAvailable),
      marksObtained: roundTwo(marksObtained),
      accuracyPercentage,
      averageScorePercentage,
      weakSubjectStatus: weakAssessment.status,
      isWeak: weakAssessment.isWeak,
      latestPerformance: toSnap(latestEntry),
      bestPerformance: toSnap(bestEntry),
    });

    if (weakAssessment.isWeak && weakAssessment.reason) {
      weakSubjects.push({
        subjectId: bucket.subjectId,
        subjectSlug: bucket.subjectSlug,
        subjectName: bucket.subjectName,
        accuracyPercentage,
        averageScorePercentage,
        completedAttemptsCount,
        answeredQuestions,
        reason: weakAssessment.reason,
      });
    }
  }

  const boundedTrend = allTrendPoints.slice(-query.trendLimit);

  return {
    totalCompletedAttempts,
    weakSubjects,
    subjects,
    trend: boundedTrend,
  };
}

export class StudentSubjectAnalyticsService {
  constructor(
    private readonly repo: StudentSubjectAnalyticsRepository,
    private readonly nowProvider: () => string = () => new Date().toISOString()
  ) {}

  async getSubjectAnalytics(
    student: StudentPrincipalDto,
    filters: StudentSubjectAnalyticsFilterInput = {}
  ): Promise<StudentSubjectAnalyticsDto> {
    assertActiveStudentPrincipal(student);

    const normalized = normalizeFilters(filters, student.targetClass);
    const aggregated = await this.repo.getSubjectAnalytics({
      studentUserId: student.id,
      examSlug: normalized.examSlug,
      targetClass: normalized.targetClass,
      fromDateIso: normalized.fromDateIso,
      toDateIso: normalized.toDateIso,
      trendLimit: normalized.trendLimit,
    });

    return {
      serverTime: this.nowProvider(),
      profile: {
        id: student.id,
        displayName: student.displayName,
        targetClass: student.targetClass,
      },
      filters: {
        examSlug: normalized.examSlug,
        targetClass: normalized.targetClass,
        fromDate: normalized.fromDateLabel,
        toDate: normalized.toDateLabel,
        trendLimit: normalized.trendLimit,
      },
      populationScope: {
        allFilteredAttemptsSummarized: aggregated.totalCompletedAttempts,
        recentAttemptsShownInTrend: aggregated.trend.length,
        trendLimit: normalized.trendLimit,
        isTrendTruncated: aggregated.totalCompletedAttempts > aggregated.trend.length,
      },
      thresholds: WEAK_SUBJECT_THRESHOLDS,
      totalCompletedAttempts: aggregated.totalCompletedAttempts,
      weakSubjects: aggregated.weakSubjects,
      subjects: aggregated.subjects,
      trend: aggregated.trend,
    };
  }
}
