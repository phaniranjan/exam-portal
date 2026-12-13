import type { StudentPrincipalDto } from '@/src/application/dto/studentAuth';
import type {
  StudentPerformanceSummaryDto,
  StudentPerformanceSummaryMetricsDto,
  StudentScoreSnapshotDto,
} from '@/src/application/dto/studentAnalytics';
import { StudentAuthForbiddenError } from '@/src/application/services/studentAuthService';
import type { AttemptStatus } from '@/src/domain/attempts';

export class InvalidStudentAnalyticsFilterError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidStudentAnalyticsFilterError';
  }
}

export interface StudentPerformanceSummaryFilterInput {
  readonly examSlug?: string;
  readonly targetClass?: 6 | 9;
}

export interface StudentPerformanceSummaryRepoQuery {
  readonly studentUserId: string;
  readonly examSlug: string | null;
  readonly targetClass: 6 | 9 | null;
}

export interface StudentPerformanceSummaryAggregationResult {
  readonly summary: StudentPerformanceSummaryMetricsDto;
  readonly latestAttempt: StudentScoreSnapshotDto | null;
  readonly bestAttempt: StudentScoreSnapshotDto | null;
}

export interface StudentAnalyticsRepository {
  getPerformanceSummary(
    query: StudentPerformanceSummaryRepoQuery
  ): Promise<StudentPerformanceSummaryAggregationResult>;
}

export interface AnalyticsEvaluationItemInput {
  readonly status: 'correct' | 'incorrect' | 'unanswered';
}

export interface AnalyticsEvaluationAggregateInput {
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
    readonly totalScore: number;
    readonly maxScore: number;
    readonly percentage: number;
    readonly accuracy: number;
    readonly correctCount: number | null;
    readonly incorrectCount: number | null;
    readonly unansweredCount: number | null;
    readonly evaluatedAt: string;
    readonly items: readonly AnalyticsEvaluationItemInput[];
  } | null;
}

const EXAM_SLUG_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/i;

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

function normalizeFilters(
  rawFilters: StudentPerformanceSummaryFilterInput | undefined,
  studentTargetClass: 6 | 9 | null
): {
  readonly examSlug: string | null;
  readonly targetClass: 6 | 9 | null;
} {
  const requestedClass = rawFilters?.targetClass ?? null;
  if (requestedClass !== null && requestedClass !== 6 && requestedClass !== 9) {
    throw new InvalidStudentAnalyticsFilterError('targetClass filter must be 6 or 9.');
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
  let normalizedSlug: string | null = null;
  if (trimmedSlug.length > 0) {
    if (!EXAM_SLUG_REGEX.test(trimmedSlug)) {
      throw new InvalidStudentAnalyticsFilterError('examSlug contains invalid characters.');
    }
    normalizedSlug = trimmedSlug.toLowerCase();
  }

  return {
    examSlug: normalizedSlug,
    targetClass: studentTargetClass ?? requestedClass,
  };
}

/**
 * Pure reference aggregation mirroring `public.get_student_performance_summary()` for
 * deterministic unit tests without PostgreSQL dependencies.
 */
export function aggregateStudentPerformanceSummary(
  records: readonly AnalyticsEvaluationAggregateInput[],
  query: StudentPerformanceSummaryRepoQuery
): StudentPerformanceSummaryAggregationResult {
  const scopedAttemptsById = new Map<
    string,
    {
      attemptId: string;
      paperId: string;
      paperTitle: string;
      examSlug: string | null;
      examName: string | null;
      targetClass: number;
      status: AttemptStatus;
      submittedAt: string | null;
      evaluation: AnalyticsEvaluationAggregateInput['evaluation'];
    }
  >();

  for (const rec of records) {
    if (rec.userId !== query.studentUserId) continue;
    if (
      query.examSlug !== null &&
      (rec.examSlug ?? '').toLowerCase() !== query.examSlug
    ) {
      continue;
    }
    if (query.targetClass !== null && rec.targetClass !== query.targetClass) {
      continue;
    }

    const existing = scopedAttemptsById.get(rec.attemptId);
    const incomingEval =
      rec.status === 'EVALUATED' && rec.evaluation?.isCurrent ? rec.evaluation : null;

    if (!existing) {
      scopedAttemptsById.set(rec.attemptId, {
        attemptId: rec.attemptId,
        paperId: rec.paperId,
        paperTitle: rec.paperTitle,
        examSlug: rec.examSlug,
        examName: rec.examName,
        targetClass: rec.targetClass,
        status: rec.status,
        submittedAt: rec.submittedAt,
        evaluation: incomingEval,
      });
      continue;
    }

    if (
      incomingEval &&
      (!existing.evaluation ||
        incomingEval.evaluationRevision > existing.evaluation.evaluationRevision ||
        (incomingEval.evaluationRevision === existing.evaluation.evaluationRevision &&
          Date.parse(incomingEval.evaluatedAt) > Date.parse(existing.evaluation.evaluatedAt)))
    ) {
      existing.evaluation = incomingEval;
    }
  }

  const scopedAttempts = Array.from(scopedAttemptsById.values());
  const totalAttempts = scopedAttempts.length;

  const evaluatedEntries = scopedAttempts
    .filter(
      (entry): entry is typeof entry & { evaluation: NonNullable<typeof entry.evaluation> } =>
        entry.status === 'EVALUATED' && entry.evaluation !== null && entry.evaluation.isCurrent
    )
    .map((entry) => {
      const ev = entry.evaluation;
      const items = ev.items;
      const hasItems = items.length > 0;
      const correctCount = hasItems
        ? items.filter((item) => item.status === 'correct').length
        : (ev.correctCount ?? 0);
      const incorrectCount = hasItems
        ? items.filter((item) => item.status === 'incorrect').length
        : (ev.incorrectCount ?? 0);
      const unansweredCount = hasItems
        ? items.filter((item) => item.status === 'unanswered').length
        : (ev.unansweredCount ?? 0);
      const questionCount = hasItems
        ? items.length
        : correctCount + incorrectCount + unansweredCount;

      const accuracy = hasItems
        ? correctCount + incorrectCount > 0
          ? roundTwo((correctCount / (correctCount + incorrectCount)) * 100)
          : 0
        : roundTwo(ev.accuracy);

      const percentage =
        ev.maxScore > 0
          ? roundTwo(ev.percentage)
          : 0;

      const snapshot: StudentScoreSnapshotDto = {
        attemptId: entry.attemptId,
        paperId: entry.paperId,
        paperTitle: entry.paperTitle,
        examSlug: entry.examSlug,
        examName: entry.examName,
        targetClass: entry.targetClass,
        totalScore: roundTwo(ev.totalScore),
        maxScore: roundTwo(ev.maxScore),
        percentage,
        accuracy,
        submittedAt: entry.submittedAt,
        evaluatedAt: ev.evaluatedAt,
      };

      return {
        snapshot,
        questionCount,
        correctCount,
        incorrectCount,
        unansweredCount,
      };
    });

  const completedAttempts = evaluatedEntries.length;
  if (completedAttempts === 0) {
    return {
      summary: {
        totalAttempts,
        completedAttempts: 0,
        averageScore: 0,
        averagePercentage: 0,
        bestScore: 0,
        bestPercentage: 0,
        latestScore: 0,
        latestPercentage: 0,
        accuracy: 0,
        completionRate: 0,
        totalQuestionsEvaluated: 0,
        totalCorrect: 0,
        totalIncorrect: 0,
        totalUnanswered: 0,
      },
      latestAttempt: null,
      bestAttempt: null,
    };
  }

  let totalScoreSum = 0;
  let totalPercentageSum = 0;
  let bestScore = evaluatedEntries[0]!.snapshot.totalScore;
  let bestPercentage = evaluatedEntries[0]!.snapshot.percentage;
  let totalQuestionsEvaluated = 0;
  let totalCorrect = 0;
  let totalIncorrect = 0;
  let totalUnanswered = 0;

  for (const item of evaluatedEntries) {
    totalScoreSum += item.snapshot.totalScore;
    totalPercentageSum += item.snapshot.percentage;
    if (item.snapshot.totalScore > bestScore) {
      bestScore = item.snapshot.totalScore;
    }
    if (item.snapshot.percentage > bestPercentage) {
      bestPercentage = item.snapshot.percentage;
    }
    totalQuestionsEvaluated += item.questionCount;
    totalCorrect += item.correctCount;
    totalIncorrect += item.incorrectCount;
    totalUnanswered += item.unansweredCount;
  }

  const latestSorted = [...evaluatedEntries].sort((a, b) => {
    const aPrimary = Date.parse(a.snapshot.submittedAt ?? a.snapshot.evaluatedAt) || 0;
    const bPrimary = Date.parse(b.snapshot.submittedAt ?? b.snapshot.evaluatedAt) || 0;
    if (bPrimary !== aPrimary) return bPrimary - aPrimary;
    const aEval = Date.parse(a.snapshot.evaluatedAt) || 0;
    const bEval = Date.parse(b.snapshot.evaluatedAt) || 0;
    if (bEval !== aEval) return bEval - aEval;
    return b.snapshot.attemptId.localeCompare(a.snapshot.attemptId);
  });

  const bestSorted = [...evaluatedEntries].sort((a, b) => {
    if (b.snapshot.percentage !== a.snapshot.percentage) {
      return b.snapshot.percentage - a.snapshot.percentage;
    }
    if (b.snapshot.totalScore !== a.snapshot.totalScore) {
      return b.snapshot.totalScore - a.snapshot.totalScore;
    }
    const aPrimary = Date.parse(a.snapshot.submittedAt ?? a.snapshot.evaluatedAt) || 0;
    const bPrimary = Date.parse(b.snapshot.submittedAt ?? b.snapshot.evaluatedAt) || 0;
    if (bPrimary !== aPrimary) return bPrimary - aPrimary;
    return a.snapshot.attemptId.localeCompare(b.snapshot.attemptId);
  });

  const latestAttempt = latestSorted[0]!.snapshot;
  const bestAttempt = bestSorted[0]!.snapshot;
  const attemptedQuestions = totalCorrect + totalIncorrect;

  return {
    summary: {
      totalAttempts,
      completedAttempts,
      averageScore: roundTwo(totalScoreSum / completedAttempts),
      averagePercentage: roundTwo(totalPercentageSum / completedAttempts),
      bestScore: roundTwo(bestScore),
      bestPercentage: roundTwo(bestPercentage),
      latestScore: latestAttempt.totalScore,
      latestPercentage: latestAttempt.percentage,
      accuracy: attemptedQuestions > 0 ? roundTwo((totalCorrect / attemptedQuestions) * 100) : 0,
      completionRate:
        totalAttempts > 0 ? roundTwo((completedAttempts / totalAttempts) * 100) : 0,
      totalQuestionsEvaluated,
      totalCorrect,
      totalIncorrect,
      totalUnanswered,
    },
    latestAttempt,
    bestAttempt,
  };
}

export class StudentAnalyticsService {
  constructor(
    private readonly repo: StudentAnalyticsRepository,
    private readonly nowProvider: () => string = () => new Date().toISOString()
  ) {}

  async getPerformanceSummary(
    student: StudentPrincipalDto,
    filters: StudentPerformanceSummaryFilterInput = {}
  ): Promise<StudentPerformanceSummaryDto> {
    assertActiveStudentPrincipal(student);

    const normalized = normalizeFilters(filters, student.targetClass);
    const aggregated = await this.repo.getPerformanceSummary({
      studentUserId: student.id,
      examSlug: normalized.examSlug,
      targetClass: normalized.targetClass,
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
      },
      summary: aggregated.summary,
      latestAttempt: aggregated.latestAttempt,
      bestAttempt: aggregated.bestAttempt,
    };
  }
}
