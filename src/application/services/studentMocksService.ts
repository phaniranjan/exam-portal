import type { StudentPrincipalDto } from '@/src/application/dto/studentAuth';
import type {
  StudentMockActiveAttemptSummaryDto,
  StudentMockAttemptState,
  StudentMockDetailDto,
  StudentMockLanguageCode,
  StudentMockLatestResultSummaryDto,
  StudentMockListItemDto,
  StudentMocksListDto,
} from '@/src/application/dto/studentMocks';
import { StudentAuthForbiddenError } from '@/src/application/services/studentAuthService';

export class InvalidStudentMockFilterError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidStudentMockFilterError';
  }
}

export class PublishedMockNotFoundError extends Error {
  constructor(message = 'Published mock test was not found or is no longer visible.') {
    super(message);
    this.name = 'PublishedMockNotFoundError';
  }
}

export interface PublishedGeneratedMockRecord {
  readonly id: string;
  readonly examId: string;
  readonly examSlug: string | null;
  readonly examName: string | null;
  readonly title: string;
  readonly year: number;
  readonly targetClass: number;
  readonly durationMinutes: number;
  readonly totalMarks: number;
  readonly sections: readonly string[];
  readonly languageCode: StudentMockLanguageCode;
  readonly shuffleQuestions: boolean;
  readonly shuffleOptions: boolean;
  readonly negativeMarkingEnabled: boolean;
  readonly paperOrigin: string;
  readonly isPublished: boolean;
  readonly isStudentVisible: boolean;
  readonly publishedAt: string | null;
  readonly questionCount: number;
}

export interface StudentMockAttemptSummaryRecord {
  readonly id: string;
  readonly userId: string | null;
  readonly paperId: string;
  readonly status: string;
  readonly startedAt: string | null;
  readonly expiresAt: string | null;
  readonly submittedAt: string | null;
  readonly evaluatedAt: string | null;
  readonly responses: Readonly<Record<string, string>>;
  readonly lastSyncVersion: number;
}

export interface StudentMockEvaluationSummaryRecord {
  readonly id: string;
  readonly attemptId: string;
  readonly totalScore: number;
  readonly maxScore: number;
  readonly percentage: number;
  readonly accuracy: number;
  readonly evaluatedAt: string;
}

export interface StudentMockListFilters {
  readonly examSlug?: string;
  readonly targetClass?: 6 | 9;
  readonly languageCode?: StudentMockLanguageCode;
  readonly attemptState?: StudentMockAttemptState;
  readonly searchQuery?: string;
}

export interface StudentMocksRepository {
  listPublishedGeneratedMocks(): Promise<readonly PublishedGeneratedMockRecord[]>;
  listStudentAttemptsForPapers(
    studentUserId: string,
    paperIds: readonly string[]
  ): Promise<readonly StudentMockAttemptSummaryRecord[]>;
  listCurrentEvaluationsForAttempts(
    attemptIds: readonly string[],
    studentUserId?: string
  ): Promise<readonly StudentMockEvaluationSummaryRecord[]>;
}

const VALID_LANGUAGES: readonly StudentMockLanguageCode[] = ['en', 'hi', 'bilingual_en_hi'];
const VALID_ATTEMPT_STATES: readonly StudentMockAttemptState[] = [
  'not_started',
  'in_progress',
  'completed',
];

function validateFilters(
  rawFilters: StudentMockListFilters | undefined,
  studentTargetClass: 6 | 9 | null
): {
  readonly examSlug: string | null;
  readonly targetClass: 6 | 9 | null;
  readonly languageCode: StudentMockLanguageCode | null;
  readonly attemptState: StudentMockAttemptState | null;
  readonly searchQuery: string | null;
} {
  const requestedClass = rawFilters?.targetClass ?? null;
  if (requestedClass !== null && requestedClass !== 6 && requestedClass !== 9) {
    throw new InvalidStudentMockFilterError('targetClass filter must be 6 or 9.');
  }
  if (
    studentTargetClass !== null &&
    requestedClass !== null &&
    requestedClass !== studentTargetClass
  ) {
    throw new StudentAuthForbiddenError(
      `Students registered for Class ${studentTargetClass} cannot access Class ${requestedClass} mocks.`
    );
  }

  const languageCode = rawFilters?.languageCode ?? null;
  if (languageCode !== null && !VALID_LANGUAGES.includes(languageCode)) {
    throw new InvalidStudentMockFilterError(`Invalid languageCode filter "${languageCode}".`);
  }

  const attemptState = rawFilters?.attemptState ?? null;
  if (attemptState !== null && !VALID_ATTEMPT_STATES.includes(attemptState)) {
    throw new InvalidStudentMockFilterError(`Invalid attemptState filter "${attemptState}".`);
  }

  const examSlug = rawFilters?.examSlug?.trim().toLowerCase() || null;
  const searchQuery = rawFilters?.searchQuery?.trim() || null;

  return {
    examSlug,
    targetClass: studentTargetClass ?? requestedClass,
    languageCode,
    attemptState,
    searchQuery,
  };
}

export function isPublishedGeneratedMockEligibleForStudent(
  mock: PublishedGeneratedMockRecord,
  effectiveTargetClass: 6 | 9 | null
): boolean {
  if (
    mock.paperOrigin !== 'GENERATED_MOCK' ||
    !mock.isPublished ||
    !mock.isStudentVisible ||
    mock.questionCount <= 0
  ) {
    return false;
  }
  if (effectiveTargetClass === null) {
    return true;
  }
  return mock.targetClass === effectiveTargetClass;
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

function hydrateStudentMockItem(params: {
  readonly mock: PublishedGeneratedMockRecord;
  readonly paperAttempts: readonly StudentMockAttemptSummaryRecord[];
  readonly evalByAttemptId: ReadonlyMap<string, StudentMockEvaluationSummaryRecord>;
  readonly nowMs: number;
}): StudentMockListItemDto {
  const { mock, paperAttempts, evalByAttemptId, nowMs } = params;

  // Unexpired IN_PROGRESS attempt (server clock, zero grace period: now >= expiresAt is expired)
  let activeAttempt: StudentMockActiveAttemptSummaryDto | null = null;
  const sortedInProgress = paperAttempts
    .filter((a) => a.status === 'IN_PROGRESS')
    .sort((a, b) => Date.parse(b.startedAt ?? '') - Date.parse(a.startedAt ?? ''));

  for (const att of sortedInProgress) {
    const expiresMs = att.expiresAt ? Date.parse(att.expiresAt) : Number.NaN;
    if (!Number.isFinite(expiresMs) || nowMs >= expiresMs || !att.startedAt || !att.expiresAt) {
      continue;
    }
    const remainingSeconds = Math.max(0, Math.floor((expiresMs - nowMs) / 1000));
    const answeredCount = Object.values(att.responses).filter(
      (val) => typeof val === 'string' && val.trim().length > 0
    ).length;
    activeAttempt = {
      attemptId: att.id,
      startedAt: att.startedAt,
      expiresAt: att.expiresAt,
      remainingSeconds,
      answeredCount,
      lastSyncVersion: att.lastSyncVersion,
    };
    break;
  }

  const evaluatedPairs = paperAttempts
    .filter((a) => a.status === 'EVALUATED')
    .map((att) => ({
      attempt: att,
      evaluation: evalByAttemptId.get(att.id) ?? null,
    }))
    .filter(
      (
        pair
      ): pair is {
        attempt: StudentMockAttemptSummaryRecord;
        evaluation: StudentMockEvaluationSummaryRecord;
      } => pair.evaluation !== null
    )
    .sort(
      (a, b) =>
        Date.parse(b.attempt.submittedAt ?? b.evaluation.evaluatedAt) -
        Date.parse(a.attempt.submittedAt ?? a.evaluation.evaluatedAt)
    );

  const completedAttemptCount = evaluatedPairs.length;
  const latestPair = evaluatedPairs[0] ?? null;
  const latestResult: StudentMockLatestResultSummaryDto | null = latestPair
    ? {
        attemptId: latestPair.attempt.id,
        evaluationId: latestPair.evaluation.id,
        totalScore: latestPair.evaluation.totalScore,
        maxScore: latestPair.evaluation.maxScore,
        percentage: latestPair.evaluation.percentage,
        accuracy: latestPair.evaluation.accuracy,
        submittedAt: latestPair.attempt.submittedAt ?? latestPair.evaluation.evaluatedAt,
        evaluatedAt: latestPair.evaluation.evaluatedAt,
      }
    : null;

  const bestPercentage =
    evaluatedPairs.length > 0
      ? Math.max(...evaluatedPairs.map((pair) => pair.evaluation.percentage))
      : null;

  const attemptState: StudentMockAttemptState = activeAttempt
    ? 'in_progress'
    : completedAttemptCount > 0
      ? 'completed'
      : 'not_started';

  return {
    id: mock.id,
    examId: mock.examId,
    examSlug: mock.examSlug,
    examName: mock.examName,
    title: mock.title,
    year: mock.year,
    targetClass: mock.targetClass,
    durationMinutes: mock.durationMinutes,
    totalMarks: mock.totalMarks,
    sections: [...mock.sections],
    questionCount: mock.questionCount,
    languageCode: mock.languageCode,
    shuffleQuestions: mock.shuffleQuestions,
    shuffleOptions: mock.shuffleOptions,
    negativeMarkingEnabled: mock.negativeMarkingEnabled,
    publishedAt: mock.publishedAt,
    attemptState,
    activeAttempt,
    completedAttemptCount,
    latestResult,
    bestPercentage,
  };
}

function buildInstructionsRules(mock: PublishedGeneratedMockRecord): readonly string[] {
  const rules: string[] = [
    `This mock contains ${mock.questionCount} questions for ${mock.totalMarks} total marks across ${mock.durationMinutes} minutes.`,
    'The server timer starts immediately when you confirm and begin the mock.',
    'There is zero grace period: your last server-saved answers auto-submit when time expires.',
    mock.negativeMarkingEnabled
      ? 'Negative marking applies for incorrect responses according to question-level marks.'
      : 'There is no negative marking for wrong or skipped answers in this mock.',
    mock.shuffleQuestions || mock.shuffleOptions
      ? 'Question and/or option order is frozen per attempt on the server so refreshing preserves your exact layout.'
      : 'Questions and options remain in fixed order for the duration of your attempt.',
    'Only one active exam session tab is permitted at a time; your latest server-acknowledged answers stay protected.',
  ];
  return rules;
}

export class StudentMocksService {
  constructor(
    private readonly repo: StudentMocksRepository,
    private readonly nowProvider: () => string = () => new Date().toISOString()
  ) {}

  async listMocks(input: {
    readonly expiresAt: string;
    readonly student: StudentPrincipalDto;
    readonly filters?: StudentMockListFilters;
  }): Promise<StudentMocksListDto> {
    const { student } = input;
    assertActiveStudentPrincipal(student);

    const filters = validateFilters(input.filters, student.targetClass);
    const nowIso = this.nowProvider();
    const nowMs = Date.parse(nowIso);

    const catalog = await this.repo.listPublishedGeneratedMocks();
    const classEligibleMocks = catalog.filter((mock) =>
      isPublishedGeneratedMockEligibleForStudent(mock, filters.targetClass)
    );

    const paperIds = classEligibleMocks.map((mock) => mock.id);
    const ownedAttempts =
      paperIds.length > 0
        ? (await this.repo.listStudentAttemptsForPapers(student.id, paperIds)).filter(
            (attempt) => attempt.userId === student.id
          )
        : [];

    const evaluatedAttemptIds = ownedAttempts
      .filter((attempt) => attempt.status === 'EVALUATED')
      .map((attempt) => attempt.id);
    const currentEvaluations =
      evaluatedAttemptIds.length > 0
        ? await this.repo.listCurrentEvaluationsForAttempts(evaluatedAttemptIds, student.id)
        : [];

    const evalByAttemptId = new Map<string, StudentMockEvaluationSummaryRecord>(
      currentEvaluations.map((ev) => [ev.attemptId, ev])
    );

    const attemptsByPaperId = new Map<string, StudentMockAttemptSummaryRecord[]>();
    for (const attempt of ownedAttempts) {
      const list = attemptsByPaperId.get(attempt.paperId) ?? [];
      list.push(attempt);
      attemptsByPaperId.set(attempt.paperId, list);
    }

    let inProgressCount = 0;
    let completedCount = 0;
    let notStartedCount = 0;

    const hydratedItems: StudentMockListItemDto[] = classEligibleMocks.map((mock) => {
      const item = hydrateStudentMockItem({
        mock,
        paperAttempts: attemptsByPaperId.get(mock.id) ?? [],
        evalByAttemptId,
        nowMs,
      });

      if (item.attemptState === 'in_progress') inProgressCount += 1;
      else if (item.attemptState === 'completed') completedCount += 1;
      else notStartedCount += 1;

      return item;
    });

    const filteredMocks = hydratedItems.filter((item) => {
      if (filters.examSlug && (item.examSlug ?? '').toLowerCase() !== filters.examSlug) {
        return false;
      }
      if (filters.languageCode && item.languageCode !== filters.languageCode) {
        return false;
      }
      if (filters.attemptState && item.attemptState !== filters.attemptState) {
        return false;
      }
      if (filters.searchQuery) {
        const needle = filters.searchQuery.toLowerCase();
        const haystack = `${item.title} ${item.examName ?? ''} ${item.sections.join(' ')}`.toLowerCase();
        if (!haystack.includes(needle)) {
          return false;
        }
      }
      return true;
    });

    return {
      serverTime: nowIso,
      profile: {
        id: student.id,
        displayName: student.displayName,
        targetClass: student.targetClass,
        accountStatus: student.accountStatus,
        sessionStatus: 'active',
        sessionExpiresAt: input.expiresAt,
      },
      filters,
      summary: {
        totalAvailable: classEligibleMocks.length,
        inProgressCount,
        completedCount,
        notStartedCount,
      },
      mocks: filteredMocks,
    };
  }

  async getMockDetail(input: {
    readonly paperId: string;
    readonly expiresAt: string;
    readonly student: StudentPrincipalDto;
  }): Promise<StudentMockDetailDto> {
    const { student } = input;
    assertActiveStudentPrincipal(student);

    const paperId = input.paperId?.trim() ?? '';
    if (!paperId) {
      throw new InvalidStudentMockFilterError('paperId is required.');
    }

    const nowIso = this.nowProvider();
    const nowMs = Date.parse(nowIso);
    const catalog = await this.repo.listPublishedGeneratedMocks();

    const matched = catalog.find(
      (mock) =>
        mock.id === paperId &&
        mock.paperOrigin === 'GENERATED_MOCK' &&
        mock.isPublished &&
        mock.isStudentVisible &&
        mock.questionCount > 0
    );

    if (!matched) {
      throw new PublishedMockNotFoundError(
        `Mock test "${paperId}" was not found or is no longer visible.`
      );
    }

    if (student.targetClass !== null && matched.targetClass !== student.targetClass) {
      throw new StudentAuthForbiddenError(
        `Students registered for Class ${student.targetClass} cannot access Class ${matched.targetClass} mocks.`
      );
    }

    const ownedAttempts = (
      await this.repo.listStudentAttemptsForPapers(student.id, [matched.id])
    ).filter((attempt) => attempt.userId === student.id);

    const evaluatedAttemptIds = ownedAttempts
      .filter((attempt) => attempt.status === 'EVALUATED')
      .map((attempt) => attempt.id);
    const currentEvaluations =
      evaluatedAttemptIds.length > 0
        ? await this.repo.listCurrentEvaluationsForAttempts(evaluatedAttemptIds, student.id)
        : [];
    const evalByAttemptId = new Map<string, StudentMockEvaluationSummaryRecord>(
      currentEvaluations.map((ev) => [ev.attemptId, ev])
    );

    const hydrated = hydrateStudentMockItem({
      mock: matched,
      paperAttempts: ownedAttempts,
      evalByAttemptId,
      nowMs,
    });

    return {
      serverTime: nowIso,
      profile: {
        id: student.id,
        displayName: student.displayName,
        targetClass: student.targetClass,
        accountStatus: student.accountStatus,
        sessionStatus: 'active',
        sessionExpiresAt: input.expiresAt,
      },
      mock: hydrated,
      instructions: {
        durationMinutes: matched.durationMinutes,
        questionCount: matched.questionCount,
        totalMarks: matched.totalMarks,
        sections: [...matched.sections],
        languageCode: matched.languageCode,
        shuffleQuestions: matched.shuffleQuestions,
        shuffleOptions: matched.shuffleOptions,
        negativeMarkingEnabled: matched.negativeMarkingEnabled,
        rules: buildInstructionsRules(matched),
      },
    };
  }
}
