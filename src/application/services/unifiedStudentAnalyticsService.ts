import type { StudentPrincipalDto } from '@/src/application/dto/studentAuth';
import type {
  UnifiedActivityHistoryItemDto,
  UnifiedActivityKind,
  UnifiedActivitySourceFilter,
  UnifiedAnalyticsSummaryDto,
  UnifiedProvenanceStatus,
  UnifiedStudentAnalyticsResponseDto,
  UnifiedSubjectTrendConfigDto,
  UnifiedSubjectTrendPointDto,
  UnifiedSubjectTrendSummaryDto,
  UnifiedTrendDirection,
} from '@/src/application/dto/unifiedStudentAnalytics';
import { StudentAuthForbiddenError } from '@/src/application/services/studentAuthService';

export const SUBJECT_TREND_CONFIG: UnifiedSubjectTrendConfigDto = {
  minEvaluations: 6,
  windowSize: 3,
  movementThresholdPoints: 5,
};

export const DEFAULT_UNIFIED_HISTORY_LIMIT = 20;
export const MAX_UNIFIED_HISTORY_LIMIT = 50;
const MAX_CURSOR_STRING_LENGTH = 512;
const EXAM_SLUG_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/i;
const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_ONLY_REGEX = /^\d{4}-\d{2}-\d{2}$/;
const ALLOWED_ACTIVITY_KINDS = new Set<UnifiedActivityKind>([
  'GENERATED_MOCK',
  'HISTORICAL_PAPER',
  'SUBJECT_PRACTICE',
]);

export class InvalidUnifiedAnalyticsFilterError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidUnifiedAnalyticsFilterError';
  }
}

export interface UnifiedAnalyticsCursor {
  readonly evaluatedAt: string;
  readonly activityKind: UnifiedActivityKind;
  readonly id: string;
}

export interface UnifiedStudentAnalyticsFilterInput {
  readonly examSlug?: string;
  readonly targetClass?: 6 | 9;
  readonly subjectId?: string;
  readonly activityKind?: UnifiedActivitySourceFilter;
  readonly fromDate?: string;
  readonly toDate?: string;
  readonly limit?: number;
  readonly cursor?: string;
}

export interface UnifiedAnalyticsRepoQuery {
  readonly studentUserId: string;
  readonly examSlug: string | null;
  readonly targetClass: 6 | 9 | null;
  readonly subjectId: string | null;
  readonly activityKind: UnifiedActivitySourceFilter;
  readonly fromDateIso: string | null;
  readonly toDateIso: string | null;
  readonly limit: number;
  readonly cursor: UnifiedAnalyticsCursor | null;
}

export interface UnifiedHistoryRowRecord {
  readonly id: string;
  readonly activityKind: UnifiedActivityKind;
  readonly title: string;
  readonly examSlug: string | null;
  readonly examName: string | null;
  readonly targetClass: number;
  readonly paperId: string | null;
  readonly subjectId: string | null;
  readonly subjectSlug: string | null;
  readonly subjectName: string | null;
  readonly submissionReason: string | null;
  readonly startedAt: string | null;
  readonly submittedAt: string | null;
  readonly evaluatedAt: string;
  readonly timeTakenSeconds: number;
  readonly totalScore: number;
  readonly maxScore: number;
  readonly percentage: number;
  readonly accuracy: number;
  readonly correctCount: number;
  readonly incorrectCount: number;
  readonly unansweredCount: number;
  readonly evaluationRevision: number;
  readonly provenanceStatus: UnifiedProvenanceStatus;
}

export interface UnifiedSubjectTrendRepoGroup {
  readonly subjectId: string;
  readonly subjectSlug: string;
  readonly subjectName: string;
  readonly displayOrder: number;
  readonly points: readonly UnifiedSubjectTrendPointDto[];
}

export interface UnifiedAnalyticsRepositoryResult {
  readonly summary: UnifiedAnalyticsSummaryDto;
  readonly historyItems: readonly UnifiedHistoryRowRecord[];
  readonly hasMoreHistory: boolean;
  readonly subjectTrendRows: readonly UnifiedSubjectTrendRepoGroup[];
}

export interface UnifiedStudentAnalyticsRepository {
  getUnifiedAnalytics(
    query: UnifiedAnalyticsRepoQuery
  ): Promise<UnifiedAnalyticsRepositoryResult>;
}

function roundTwo(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round(value * 100) / 100;
}

/**
 * Classifies subject performance trajectory strictly from chronologically ordered
 * evaluation percentages using the configured 6-evaluation minimum, 3v3 window comparison,
 * and +/-5 percentage-point threshold.
 */
export function classifySubjectTrend(chronologicalPercentages: readonly number[]): {
  readonly trend: UnifiedTrendDirection;
  readonly latestWindowAverage: number | null;
  readonly previousWindowAverage: number | null;
  readonly deltaPercentagePoints: number | null;
} {
  if (chronologicalPercentages.length < SUBJECT_TREND_CONFIG.minEvaluations) {
    return {
      trend: 'INSUFFICIENT_DATA',
      latestWindowAverage: null,
      previousWindowAverage: null,
      deltaPercentagePoints: null,
    };
  }

  const w = SUBJECT_TREND_CONFIG.windowSize;
  const tail = chronologicalPercentages.slice(-w * 2);
  const prevWindow = tail.slice(0, w);
  const latestWindow = tail.slice(w, w * 2);

  const prevAvg = roundTwo(prevWindow.reduce((sum, n) => sum + n, 0) / w);
  const latestAvg = roundTwo(latestWindow.reduce((sum, n) => sum + n, 0) / w);
  const delta = roundTwo(latestAvg - prevAvg);

  let trend: UnifiedTrendDirection = 'STEADY';
  if (delta >= SUBJECT_TREND_CONFIG.movementThresholdPoints) {
    trend = 'IMPROVING';
  } else if (delta <= -SUBJECT_TREND_CONFIG.movementThresholdPoints) {
    trend = 'DECLINING';
  }

  return {
    trend,
    latestWindowAverage: latestAvg,
    previousWindowAverage: prevAvg,
    deltaPercentagePoints: delta,
  };
}

const ISO_TIMESTAMPTZ_REGEX =
  /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|([+-])(\d{2})(?::?(\d{2}))?)$/i;

function isValidIsoTimestamptzString(raw: string): boolean {
  const m = raw.match(ISO_TIMESTAMPTZ_REGEX);
  if (!m) return false;

  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const hour = Number(m[4]);
  const minute = Number(m[5]);
  const second = Number(m[6]);

  if (month < 1 || month > 12) return false;
  const maxDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  if (day < 1 || day > maxDay) return false;
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59 || second < 0 || second > 59) {
    return false;
  }

  if (m[8] && m[8].toUpperCase() !== 'Z') {
    const offHour = Number(m[10] ?? 0);
    const offMin = Number(m[11] ?? 0);
    if (offHour > 23 || offMin > 59) return false;
  }

  const normalizedForParse = raw.replace(' ', 'T');
  return Number.isFinite(Date.parse(normalizedForParse));
}

export function encodeUnifiedHistoryCursor(cursor: UnifiedAnalyticsCursor): string {
  return Buffer.from(
    JSON.stringify({
      evaluatedAt: cursor.evaluatedAt,
      activityKind: cursor.activityKind,
      id: cursor.id,
    }),
    'utf8'
  ).toString('base64url');
}

export function decodeUnifiedHistoryCursor(rawCursor: string): UnifiedAnalyticsCursor {
  const trimmed = rawCursor.trim();
  if (!trimmed || trimmed.length > MAX_CURSOR_STRING_LENGTH) {
    throw new InvalidUnifiedAnalyticsFilterError('Invalid pagination cursor.');
  }

  let parsed: unknown;
  try {
    const jsonStr = Buffer.from(trimmed, 'base64url').toString('utf8');
    parsed = JSON.parse(jsonStr);
  } catch {
    throw new InvalidUnifiedAnalyticsFilterError('Malformed pagination cursor.');
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new InvalidUnifiedAnalyticsFilterError('Invalid pagination cursor structure.');
  }

  const obj = parsed as Record<string, unknown>;
  const evaluatedAt = typeof obj.evaluatedAt === 'string' ? obj.evaluatedAt.trim() : '';
  const activityKind = typeof obj.activityKind === 'string' ? obj.activityKind.trim() : '';
  const id = typeof obj.id === 'string' ? obj.id.trim() : '';

  if (!evaluatedAt || !isValidIsoTimestamptzString(evaluatedAt)) {
    throw new InvalidUnifiedAnalyticsFilterError('Pagination cursor contains invalid timestamp.');
  }
  if (!ALLOWED_ACTIVITY_KINDS.has(activityKind as UnifiedActivityKind)) {
    throw new InvalidUnifiedAnalyticsFilterError('Pagination cursor contains invalid activityKind.');
  }
  if (!UUID_REGEX.test(id)) {
    throw new InvalidUnifiedAnalyticsFilterError('Pagination cursor contains invalid ID.');
  }

  // Preserve original PostgreSQL sub-millisecond timestamp string verbatim
  return {
    evaluatedAt,
    activityKind: activityKind as UnifiedActivityKind,
    id,
  };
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

function parseDateBoundary(
  raw: string | undefined,
  bound: 'start' | 'end'
): { normalizedLabel: string | null; boundaryIso: string | null } {
  const trimmed = raw?.trim() ?? '';
  if (!trimmed) {
    return { normalizedLabel: null, boundaryIso: null };
  }

  if (DATE_ONLY_REGEX.test(trimmed)) {
    const iso =
      bound === 'start' ? `${trimmed}T00:00:00.000Z` : `${trimmed}T23:59:59.999Z`;
    const parsedMs = Date.parse(iso);
    if (!Number.isFinite(parsedMs) || new Date(parsedMs).toISOString().slice(0, 10) !== trimmed) {
      throw new InvalidUnifiedAnalyticsFilterError(`Invalid calendar date "${trimmed}".`);
    }
    return { normalizedLabel: trimmed, boundaryIso: iso };
  }

  const parsedMs = Date.parse(trimmed);
  if (!Number.isFinite(parsedMs)) {
    throw new InvalidUnifiedAnalyticsFilterError(`Invalid date filter "${trimmed}".`);
  }
  const iso = new Date(parsedMs).toISOString();
  return { normalizedLabel: iso, boundaryIso: iso };
}

function toSafeDetailHref(row: UnifiedHistoryRowRecord): string {
  if (row.activityKind === 'SUBJECT_PRACTICE') {
    return `/practice/session/${row.id}`;
  }
  return `/results/${row.id}`;
}

export class UnifiedStudentAnalyticsService {
  constructor(
    private readonly repo: UnifiedStudentAnalyticsRepository,
    private readonly nowProvider: () => string = () => new Date().toISOString()
  ) {}

  async getUnifiedAnalytics(
    student: StudentPrincipalDto,
    rawFilters: UnifiedStudentAnalyticsFilterInput = {}
  ): Promise<UnifiedStudentAnalyticsResponseDto> {
    assertActiveStudentPrincipal(student);

    const requestedClass = rawFilters.targetClass ?? null;
    if (requestedClass !== null && requestedClass !== 6 && requestedClass !== 9) {
      throw new InvalidUnifiedAnalyticsFilterError('targetClass filter must be 6 or 9.');
    }
    if (
      student.targetClass !== null &&
      requestedClass !== null &&
      requestedClass !== student.targetClass
    ) {
      throw new StudentAuthForbiddenError(
        `Students registered for Class ${student.targetClass} cannot query Class ${requestedClass} analytics.`
      );
    }

    const rawExamSlug = rawFilters.examSlug?.trim() ?? '';
    let normalizedExamSlug: string | null = null;
    if (rawExamSlug) {
      if (!EXAM_SLUG_REGEX.test(rawExamSlug)) {
        throw new InvalidUnifiedAnalyticsFilterError('examSlug contains invalid characters.');
      }
      normalizedExamSlug = rawExamSlug.toLowerCase();
    }

    const rawSubjectId = rawFilters.subjectId?.trim() ?? '';
    let normalizedSubjectId: string | null = null;
    if (rawSubjectId) {
      if (!UUID_REGEX.test(rawSubjectId)) {
        throw new InvalidUnifiedAnalyticsFilterError('subjectId must be a valid UUID.');
      }
      normalizedSubjectId = rawSubjectId;
    }

    const activityKind: UnifiedActivitySourceFilter = rawFilters.activityKind ?? 'ALL';
    if (
      activityKind !== 'ALL' &&
      activityKind !== 'MOCK_ONLY' &&
      activityKind !== 'PRACTICE_ONLY'
    ) {
      throw new InvalidUnifiedAnalyticsFilterError(
        'activityKind filter must be ALL, MOCK_ONLY, or PRACTICE_ONLY.'
      );
    }

    const from = parseDateBoundary(rawFilters.fromDate, 'start');
    const to = parseDateBoundary(rawFilters.toDate, 'end');
    if (
      from.boundaryIso &&
      to.boundaryIso &&
      Date.parse(from.boundaryIso) > Date.parse(to.boundaryIso)
    ) {
      throw new InvalidUnifiedAnalyticsFilterError('fromDate must not be after toDate.');
    }

    const limit = rawFilters.limit ?? DEFAULT_UNIFIED_HISTORY_LIMIT;
    if (
      typeof limit !== 'number' ||
      !Number.isInteger(limit) ||
      limit < 1 ||
      limit > MAX_UNIFIED_HISTORY_LIMIT
    ) {
      throw new InvalidUnifiedAnalyticsFilterError(
        `limit must be an integer between 1 and ${MAX_UNIFIED_HISTORY_LIMIT}.`
      );
    }

    const rawCursor = rawFilters.cursor?.trim() || null;
    const decodedCursor = rawCursor ? decodeUnifiedHistoryCursor(rawCursor) : null;
    const effectiveTargetClass = student.targetClass ?? requestedClass;

    const repoResult = await this.repo.getUnifiedAnalytics({
      studentUserId: student.id,
      examSlug: normalizedExamSlug,
      targetClass: effectiveTargetClass,
      subjectId: normalizedSubjectId,
      activityKind,
      fromDateIso: from.boundaryIso,
      toDateIso: to.boundaryIso,
      limit,
      cursor: decodedCursor,
    });

    const historyItems: UnifiedActivityHistoryItemDto[] = repoResult.historyItems.map((row) => ({
      ...row,
      detailHref: toSafeDetailHref(row),
    }));

    const lastItem = historyItems.at(-1);
    const nextCursor =
      repoResult.hasMoreHistory && lastItem
        ? encodeUnifiedHistoryCursor({
            evaluatedAt: lastItem.evaluatedAt,
            activityKind: lastItem.activityKind,
            id: lastItem.id,
          })
        : null;

    const subjectTrends: UnifiedSubjectTrendSummaryDto[] = repoResult.subjectTrendRows.map(
      (group) => {
        const sortedPoints = [...group.points].sort((a, b) => {
          const tsDiff = Date.parse(a.evaluatedAt) - Date.parse(b.evaluatedAt);
          if (tsDiff !== 0) return tsDiff;
          if (a.activityKind !== b.activityKind) {
            return a.activityKind.localeCompare(b.activityKind);
          }
          return a.id.localeCompare(b.id);
        });

        const classification = classifySubjectTrend(
          sortedPoints.map((pt) => pt.scorePercentage)
        );
        const mockEvaluationsCount = sortedPoints.filter(
          (pt) => pt.sourceCategory === 'MOCK'
        ).length;
        const practiceEvaluationsCount = sortedPoints.filter(
          (pt) => pt.sourceCategory === 'PRACTICE'
        ).length;

        return {
          subjectId: group.subjectId,
          subjectSlug: group.subjectSlug,
          subjectName: group.subjectName,
          displayOrder: group.displayOrder,
          trend: classification.trend,
          completedEvaluationsCount: sortedPoints.length,
          mockEvaluationsCount,
          practiceEvaluationsCount,
          latestWindowAverage: classification.latestWindowAverage,
          previousWindowAverage: classification.previousWindowAverage,
          deltaPercentagePoints: classification.deltaPercentagePoints,
          points: sortedPoints,
        };
      }
    );

    return {
      serverTime: this.nowProvider(),
      profile: {
        id: student.id,
        displayName: student.displayName,
        targetClass: student.targetClass,
      },
      filters: {
        examSlug: normalizedExamSlug,
        targetClass: effectiveTargetClass,
        subjectId: normalizedSubjectId,
        activityKind,
        fromDate: from.normalizedLabel,
        toDate: to.normalizedLabel,
        limit,
        cursor: rawCursor,
      },
      trendConfig: SUBJECT_TREND_CONFIG,
      populationScope: {
        mockKpisIncludeMultiSubjectFullPapers: true,
        practiceKpisFilteredBySubject: normalizedSubjectId !== null,
        excludedLegacyUnattributedFromSubjectTrends: true,
        ordering: 'evaluated_at DESC, activity_kind ASC, id ASC',
      },
      summary: repoResult.summary,
      history: {
        items: historyItems,
        nextCursor,
        hasMore: repoResult.hasMoreHistory,
      },
      subjectTrends,
    };
  }
}
