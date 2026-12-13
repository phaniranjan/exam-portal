import {
  assertStaffCapability,
  FourEyesViolationError,
  InvalidAdminInputError,
  InvalidLifecycleTransitionError,
  type AdminPrincipal,
  type PaperLanguageCode,
  type PaperLifecycleStatus,
  type QuestionDifficulty,
  type QuestionLifecycleStatus,
} from '@/src/domain/admin';

export type MockBlueprintStatus = 'active' | 'archived';
export type MockPaperLifecycleAction =
  | 'submit_for_review'
  | 'approve'
  | 'reject'
  | 'return_to_draft'
  | 'publish'
  | 'archive';

export interface MockTopicAllocation {
  readonly topicLabel: string;
  readonly questionCount: number;
}

export interface MockBlueprintSectionConfig {
  readonly sectionId: string | null;
  readonly sectionName: string;
  readonly subjectId: string | null;
  readonly questionCount: number;
  readonly marksPerQuestion?: number;
  readonly negativeMarksPerQuestion?: number;
  readonly topicDistribution: readonly MockTopicAllocation[];
}

export interface MockDifficultyDistribution {
  readonly easy: number;
  readonly medium: number;
  readonly difficult: number;
}

export interface MockBlueprintInput {
  readonly examId: string;
  readonly targetClass: number;
  readonly title: string;
  readonly description?: string | null;
  readonly status?: string;
  readonly totalQuestions: number;
  readonly durationMinutes: number;
  readonly marksPerQuestion: number;
  readonly negativeMarksPerQuestion?: number;
  readonly negativeMarkingEnabled?: boolean;
  readonly languageCode?: string;
  readonly shuffleQuestions?: boolean;
  readonly shuffleOptions?: boolean;
  readonly recentExclusionLimit?: number;
  readonly strictRecencyExclusion?: boolean;
  readonly allowCrossPoolOverride?: boolean;
  readonly sectionsConfig: readonly {
    readonly sectionId?: string | null;
    readonly sectionName: string;
    readonly subjectId?: string | null;
    readonly questionCount: number;
    readonly marksPerQuestion?: number;
    readonly negativeMarksPerQuestion?: number;
    readonly topicDistribution?: readonly MockTopicAllocation[];
  }[];
  readonly difficultyDistribution: MockDifficultyDistribution;
}

export interface NormalizedMockBlueprintInput {
  readonly examId: string;
  readonly targetClass: 6 | 9;
  readonly title: string;
  readonly description: string | null;
  readonly status: MockBlueprintStatus;
  readonly totalQuestions: number;
  readonly totalMarks: number;
  readonly durationMinutes: number;
  readonly marksPerQuestion: number;
  readonly negativeMarksPerQuestion: number;
  readonly negativeMarkingEnabled: boolean;
  readonly languageCode: PaperLanguageCode;
  readonly shuffleQuestions: boolean;
  readonly shuffleOptions: boolean;
  readonly recentExclusionLimit: number;
  readonly strictRecencyExclusion: boolean;
  readonly allowCrossPoolOverride: boolean;
  readonly sectionsConfig: readonly MockBlueprintSectionConfig[];
  readonly topicDistribution: readonly MockTopicAllocation[];
  readonly difficultyDistribution: MockDifficultyDistribution;
}

export interface MockBlueprintRecord extends NormalizedMockBlueprintInput {
  readonly id: string;
  readonly blueprintVersion: number;
  readonly createdBy: string;
  readonly updatedBy: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface MockCandidateQuestion {
  readonly questionId: string;
  readonly questionVersionId: string;
  readonly versionNumber: number;
  readonly examId: string;
  readonly targetClass: 6 | 9;
  readonly subjectId: string | null;
  readonly sectionId: string | null;
  readonly sectionName: string;
  readonly topicLabel: string | null;
  readonly difficulty: QuestionDifficulty;
  readonly lifecycleStatus: QuestionLifecycleStatus;
  readonly isMockEligible: boolean;
  readonly hasApprovedCurrentAnswerKey: boolean;
  readonly questionText: string;
  readonly options: Readonly<Record<string, string>>;
}

export interface SelectedMockQuestion {
  readonly questionId: string;
  readonly questionVersionId: string;
  readonly questionNumber: number;
  readonly sectionId: string | null;
  readonly sectionName: string;
  readonly subjectId: string | null;
  readonly topicLabel: string | null;
  readonly difficulty: QuestionDifficulty;
  readonly marks: number;
  readonly negativeMarks: number;
  readonly wasRecentlyUsed: boolean;
}

export interface MockShortfallItem {
  readonly bucket: string;
  readonly requested: number;
  readonly available: number;
  readonly missing: number;
}

export interface MockGenerationShortfallDiagnostics {
  readonly requestedQuestionCount: number;
  readonly selectedQuestionCount: number;
  readonly excludedRecentCount: number;
  readonly missingBySection: readonly MockShortfallItem[];
  readonly missingByTopic: readonly MockShortfallItem[];
  readonly missingByDifficulty: readonly MockShortfallItem[];
  readonly unsatisfiedConstraints: readonly string[];
}

export type MockSelectionResult =
  | {
      readonly ok: true;
      readonly seed: string;
      readonly requestedQuestionCount: number;
      readonly selectedQuestionCount: number;
      readonly reusedRecentCount: number;
      readonly excludedRecentQuestionIds: readonly string[];
      readonly selectedQuestions: readonly SelectedMockQuestion[];
    }
  | {
      readonly ok: false;
      readonly seed: string;
      readonly excludedRecentQuestionIds: readonly string[];
      readonly diagnostics: MockGenerationShortfallDiagnostics;
    };

export interface GeneratedMockPaperRecord {
  readonly id: string;
  readonly blueprintId: string | null;
  readonly blueprintVersion: number | null;
  readonly examId: string;
  readonly examSlug: string | null;
  readonly examName: string | null;
  readonly title: string;
  readonly year: number;
  readonly targetClass: 6 | 9;
  readonly durationMinutes: number;
  readonly totalMarks: number;
  readonly sections: readonly string[];
  readonly languageCode: PaperLanguageCode;
  readonly shuffleQuestions: boolean;
  readonly shuffleOptions: boolean;
  readonly negativeMarkingEnabled: boolean;
  readonly lifecycleStatus: PaperLifecycleStatus;
  readonly isPublished: boolean;
  readonly isStudentVisible: boolean;
  readonly preparedBy: string | null;
  readonly reviewedBy: string | null;
  readonly approvedBy: string | null;
  readonly publishedBy: string | null;
  readonly reviewNotes: string | null;
  readonly questionCount: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface GeneratedPaperRunRecord {
  readonly id: string;
  readonly blueprintId: string;
  readonly blueprintVersion: number;
  readonly paperId: string | null;
  readonly examId: string;
  readonly targetClass: 6 | 9;
  readonly status: 'SUCCEEDED' | 'FAILED_SHORTFALL';
  readonly requestedQuestionCount: number;
  readonly selectedQuestionCount: number;
  readonly randomSeed: string;
  readonly shortfallDiagnostics: MockGenerationShortfallDiagnostics | null;
  readonly generatedBy: string;
  readonly createdAt: string;
}

const VALID_LANGUAGES: readonly PaperLanguageCode[] = ['en', 'hi', 'bilingual_en_hi'];

function normalizeText(raw: string | null | undefined): string {
  return (raw ?? '').trim().toLowerCase();
}

export function validateAndNormalizeMockBlueprintInput(
  input: MockBlueprintInput,
  supportedTargetClasses: readonly number[]
): NormalizedMockBlueprintInput {
  const examId = input.examId?.trim() ?? '';
  if (!examId) throw new InvalidAdminInputError('examId is required.');

  if (input.targetClass !== 6 && input.targetClass !== 9) {
    throw new InvalidAdminInputError('targetClass must be 6 or 9.');
  }
  if (!supportedTargetClasses.includes(input.targetClass)) {
    throw new InvalidAdminInputError(
      `Exam does not support targetClass ${input.targetClass}.`
    );
  }

  const title = input.title?.trim() ?? '';
  if (title.length < 3 || title.length > 180) {
    throw new InvalidAdminInputError('title must be between 3 and 180 characters.');
  }
  const description = input.description?.trim() || null;
  if (description && description.length > 2000) {
    throw new InvalidAdminInputError('description cannot exceed 2000 characters.');
  }

  const status = (input.status?.trim() || 'active') as MockBlueprintStatus;
  if (status !== 'active' && status !== 'archived') {
    throw new InvalidAdminInputError('status must be "active" or "archived".');
  }

  if (!Number.isInteger(input.totalQuestions) || input.totalQuestions < 1 || input.totalQuestions > 300) {
    throw new InvalidAdminInputError('totalQuestions must be an integer between 1 and 300.');
  }
  if (!Number.isInteger(input.durationMinutes) || input.durationMinutes < 1 || input.durationMinutes > 360) {
    throw new InvalidAdminInputError('durationMinutes must be an integer between 1 and 360.');
  }
  if (typeof input.marksPerQuestion !== 'number' || !Number.isFinite(input.marksPerQuestion) || input.marksPerQuestion <= 0) {
    throw new InvalidAdminInputError('marksPerQuestion must be positive.');
  }

  const negativeMarkingEnabled = Boolean(input.negativeMarkingEnabled);
  const rawNegative = input.negativeMarksPerQuestion ?? 0;
  if (typeof rawNegative !== 'number' || !Number.isFinite(rawNegative) || rawNegative < 0) {
    throw new InvalidAdminInputError('negativeMarksPerQuestion must be >= 0.');
  }
  const negativeMarksPerQuestion = negativeMarkingEnabled ? rawNegative : 0;

  const languageCode = (input.languageCode?.trim() || 'en') as PaperLanguageCode;
  if (!VALID_LANGUAGES.includes(languageCode)) {
    throw new InvalidAdminInputError(`languageCode must be one of: ${VALID_LANGUAGES.join(', ')}.`);
  }

  const recentExclusionLimit = input.recentExclusionLimit ?? 3;
  if (!Number.isInteger(recentExclusionLimit) || recentExclusionLimit < 0 || recentExclusionLimit > 50) {
    throw new InvalidAdminInputError('recentExclusionLimit must be an integer between 0 and 50.');
  }

  if (!Array.isArray(input.sectionsConfig) || input.sectionsConfig.length === 0) {
    throw new InvalidAdminInputError('sectionsConfig must define at least one section.');
  }

  const sectionsConfig: MockBlueprintSectionConfig[] = [];
  const aggregatedTopics = new Map<string, number>();
  let sectionQuestionSum = 0;
  let computedTotalMarks = 0;

  for (const sec of input.sectionsConfig) {
    const sectionName = sec.sectionName?.trim() ?? '';
    if (!sectionName) {
      throw new InvalidAdminInputError('Each section entry must have a non-empty sectionName.');
    }
    if (!Number.isInteger(sec.questionCount) || sec.questionCount < 1) {
      throw new InvalidAdminInputError(
        `Section "${sectionName}" questionCount must be a positive integer.`
      );
    }

    const secMarks = sec.marksPerQuestion ?? input.marksPerQuestion;
    if (typeof secMarks !== 'number' || !Number.isFinite(secMarks) || secMarks <= 0) {
      throw new InvalidAdminInputError(`Section "${sectionName}" marksPerQuestion must be positive.`);
    }
    const secNeg = negativeMarkingEnabled
      ? (sec.negativeMarksPerQuestion ?? negativeMarksPerQuestion)
      : 0;
    if (typeof secNeg !== 'number' || !Number.isFinite(secNeg) || secNeg < 0) {
      throw new InvalidAdminInputError(
        `Section "${sectionName}" negativeMarksPerQuestion must be >= 0.`
      );
    }

    const normalizedTopics: MockTopicAllocation[] = [];
    let topicSum = 0;
    for (const topic of sec.topicDistribution ?? []) {
      const topicLabel = topic.topicLabel?.trim() ?? '';
      if (!topicLabel) {
        throw new InvalidAdminInputError(
          `Section "${sectionName}" contains a topic allocation without a topicLabel.`
        );
      }
      if (!Number.isInteger(topic.questionCount) || topic.questionCount < 1) {
        throw new InvalidAdminInputError(
          `Topic "${topicLabel}" in section "${sectionName}" must request at least 1 question.`
        );
      }
      topicSum += topic.questionCount;
      normalizedTopics.push({ topicLabel, questionCount: topic.questionCount });
      aggregatedTopics.set(
        topicLabel,
        (aggregatedTopics.get(topicLabel) ?? 0) + topic.questionCount
      );
    }

    if (topicSum > sec.questionCount) {
      throw new InvalidAdminInputError(
        `Topic allocations (${topicSum}) exceed questionCount (${sec.questionCount}) in section "${sectionName}".`
      );
    }

    sectionQuestionSum += sec.questionCount;
    computedTotalMarks += sec.questionCount * secMarks;
    sectionsConfig.push({
      sectionId: sec.sectionId?.trim() || null,
      sectionName,
      subjectId: sec.subjectId?.trim() || null,
      questionCount: sec.questionCount,
      marksPerQuestion: secMarks,
      negativeMarksPerQuestion: secNeg,
      topicDistribution: normalizedTopics,
    });
  }

  if (sectionQuestionSum !== input.totalQuestions) {
    throw new InvalidAdminInputError(
      `Sum of section questionCounts (${sectionQuestionSum}) must equal totalQuestions (${input.totalQuestions}).`
    );
  }

  const diff = input.difficultyDistribution;
  if (
    !diff ||
    !Number.isInteger(diff.easy) ||
    !Number.isInteger(diff.medium) ||
    !Number.isInteger(diff.difficult) ||
    diff.easy < 0 ||
    diff.medium < 0 ||
    diff.difficult < 0
  ) {
    throw new InvalidAdminInputError('difficultyDistribution counts must be non-negative integers.');
  }

  const diffSum = diff.easy + diff.medium + diff.difficult;
  if (diffSum !== input.totalQuestions) {
    throw new InvalidAdminInputError(
      `difficultyDistribution sum (${diffSum}) must equal totalQuestions (${input.totalQuestions}).`
    );
  }

  return {
    examId,
    targetClass: input.targetClass,
    title,
    description,
    status,
    totalQuestions: input.totalQuestions,
    totalMarks: Number(computedTotalMarks.toFixed(4)),
    durationMinutes: input.durationMinutes,
    marksPerQuestion: input.marksPerQuestion,
    negativeMarksPerQuestion,
    negativeMarkingEnabled,
    languageCode,
    shuffleQuestions: input.shuffleQuestions ?? true,
    shuffleOptions: input.shuffleOptions ?? true,
    recentExclusionLimit,
    strictRecencyExclusion: Boolean(input.strictRecencyExclusion),
    allowCrossPoolOverride: Boolean(input.allowCrossPoolOverride),
    sectionsConfig,
    topicDistribution: Array.from(aggregatedTopics.entries()).map(([topicLabel, questionCount]) => ({
      topicLabel,
      questionCount,
    })),
    difficultyDistribution: {
      easy: diff.easy,
      medium: diff.medium,
      difficult: diff.difficult,
    },
  };
}

function hasValidMcqOptions(options: Readonly<Record<string, string>>): boolean {
  if (!options || typeof options !== 'object') return false;
  const nonEmpty = Object.entries(options).filter(
    ([key, val]) => key.trim().length > 0 && typeof val === 'string' && val.trim().length > 0
  );
  return nonEmpty.length >= 2;
}

export function filterEligibleMockCandidates(
  candidates: readonly MockCandidateQuestion[],
  blueprint: Pick<
    NormalizedMockBlueprintInput,
    'examId' | 'targetClass' | 'allowCrossPoolOverride'
  >
): readonly MockCandidateQuestion[] {
  const bestByLogicalQuestionId = new Map<string, MockCandidateQuestion>();

  for (const cand of candidates) {
    if (cand.lifecycleStatus !== 'published') continue;
    if (!cand.isMockEligible) continue;
    if (!cand.hasApprovedCurrentAnswerKey) continue;
    if (!cand.questionText || cand.questionText.trim().length === 0) continue;
    if (!hasValidMcqOptions(cand.options)) continue;
    if (!blueprint.allowCrossPoolOverride) {
      if (cand.examId !== blueprint.examId || cand.targetClass !== blueprint.targetClass) {
        continue;
      }
    }

    const existing = bestByLogicalQuestionId.get(cand.questionId);
    if (!existing || cand.versionNumber > existing.versionNumber) {
      bestByLogicalQuestionId.set(cand.questionId, cand);
    }
  }

  return Array.from(bestByLogicalQuestionId.values());
}

function createSeededRng(seedText: string): () => number {
  let h = 2166136261;
  for (let i = 0; i < seedText.length; i += 1) {
    h ^= seedText.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  let state = h >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function seededShuffle<T>(items: readonly T[], rng: () => number): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = copy[i]!;
    copy[i] = copy[j]!;
    copy[j] = tmp;
  }
  return copy;
}

interface QuotaBucket {
  readonly section: MockBlueprintSectionConfig;
  readonly topicLabel: string | null;
  readonly count: number;
}

function candidateMatchesSection(
  cand: MockCandidateQuestion,
  sec: MockBlueprintSectionConfig
): boolean {
  if (sec.sectionId && cand.sectionId) {
    return cand.sectionId === sec.sectionId;
  }
  if (sec.subjectId && cand.subjectId) {
    return cand.subjectId === sec.subjectId;
  }
  return normalizeText(cand.sectionName) === normalizeText(sec.sectionName);
}

function candidateMatchesBucket(cand: MockCandidateQuestion, bucket: QuotaBucket): boolean {
  if (!candidateMatchesSection(cand, bucket.section)) return false;
  if (bucket.topicLabel === null) return true;
  return normalizeText(cand.topicLabel) === normalizeText(bucket.topicLabel);
}

export function selectQuestionsForMockBlueprint(params: {
  readonly blueprint: NormalizedMockBlueprintInput;
  readonly candidates: readonly MockCandidateQuestion[];
  readonly recentQuestionIds?: ReadonlySet<string>;
  readonly seed: string;
}): MockSelectionResult {
  const { blueprint, candidates, seed } = params;
  const recentSet = params.recentQuestionIds ?? new Set<string>();
  const rng = createSeededRng(seed);

  const eligibleAll = filterEligibleMockCandidates(candidates, blueprint);
  const pool = blueprint.strictRecencyExclusion
    ? eligibleAll.filter((q) => !recentSet.has(q.questionId))
    : eligibleAll;

  // Build explicit section+topic quota buckets plus section remainder buckets
  const buckets: QuotaBucket[] = [];
  for (const sec of blueprint.sectionsConfig) {
    let allocatedInTopics = 0;
    for (const topic of sec.topicDistribution) {
      buckets.push({
        section: sec,
        topicLabel: topic.topicLabel,
        count: topic.questionCount,
      });
      allocatedInTopics += topic.questionCount;
    }
    const remainder = sec.questionCount - allocatedInTopics;
    if (remainder > 0) {
      buckets.push({
        section: sec,
        topicLabel: null,
        count: remainder,
      });
    }
  }

  // Shuffle within freshness tiers (tier 0 = unseen in recent mocks, tier 1 = previously seen)
  const freshShuffled = seededShuffle(
    pool.filter((q) => !recentSet.has(q.questionId)),
    rng
  );
  const seenShuffled = blueprint.strictRecencyExclusion
    ? []
    : seededShuffle(
        pool.filter((q) => recentSet.has(q.questionId)),
        rng
      );
  const orderedPool = [...freshShuffled, ...seenShuffled];

  // Process tightest (pinned topic / fewest candidate) buckets first to avoid starvation
  const orderedBuckets = [...buckets].sort((a, b) => {
    const aPinned = a.topicLabel !== null ? 0 : 1;
    const bPinned = b.topicLabel !== null ? 0 : 1;
    if (aPinned !== bPinned) return aPinned - bPinned;
    const aAvail = orderedPool.filter((q) => candidateMatchesBucket(q, a)).length;
    const bAvail = orderedPool.filter((q) => candidateMatchesBucket(q, b)).length;
    return aAvail - bAvail;
  });

  const remainingDifficulty: Record<QuestionDifficulty, number> = {
    easy: blueprint.difficultyDistribution.easy,
    medium: blueprint.difficultyDistribution.medium,
    difficult: blueprint.difficultyDistribution.difficult,
  };

  const usedQuestionIds = new Set<string>();
  const picksBySection = new Map<string, SelectedMockQuestion[]>();
  const missingBySectionMap = new Map<string, MockShortfallItem>();
  const missingByTopic: MockShortfallItem[] = [];
  const unsatisfiedConstraints: string[] = [];

  for (const bucket of orderedBuckets) {
    let stillNeeded = bucket.count;
    const sectionKey = bucket.section.sectionName;
    const pickedHere: SelectedMockQuestion[] = [];

    while (stillNeeded > 0) {
      // Pick from difficulties that still have remaining global budget, preferring larger remaining budget
      const activeDiffs = (['easy', 'medium', 'difficult'] as const)
        .filter((d) => remainingDifficulty[d] > 0)
        .sort((a, b) => remainingDifficulty[b] - remainingDifficulty[a]);

      let chosen: MockCandidateQuestion | undefined;
      for (const diff of activeDiffs) {
        chosen = orderedPool.find(
          (cand) =>
            !usedQuestionIds.has(cand.questionId) &&
            cand.difficulty === diff &&
            candidateMatchesBucket(cand, bucket)
        );
        if (chosen) break;
      }

      if (!chosen) {
        break;
      }

      usedQuestionIds.add(chosen.questionId);
      remainingDifficulty[chosen.difficulty] -= 1;
      stillNeeded -= 1;

      pickedHere.push({
        questionId: chosen.questionId,
        questionVersionId: chosen.questionVersionId,
        questionNumber: 0,
        sectionId: bucket.section.sectionId ?? chosen.sectionId,
        sectionName: bucket.section.sectionName,
        subjectId: bucket.section.subjectId ?? chosen.subjectId,
        topicLabel: chosen.topicLabel ?? bucket.topicLabel,
        difficulty: chosen.difficulty,
        marks: bucket.section.marksPerQuestion ?? blueprint.marksPerQuestion,
        negativeMarks: blueprint.negativeMarkingEnabled
          ? (bucket.section.negativeMarksPerQuestion ?? blueprint.negativeMarksPerQuestion)
          : 0,
        wasRecentlyUsed: recentSet.has(chosen.questionId),
      });
    }

    const existingList = picksBySection.get(sectionKey) ?? [];
    existingList.push(...pickedHere);
    picksBySection.set(sectionKey, existingList);

    if (stillNeeded > 0) {
      const availInBucket = pool.filter((q) => candidateMatchesBucket(q, bucket)).length;
      if (bucket.topicLabel) {
        missingByTopic.push({
          bucket: `${bucket.section.sectionName} / ${bucket.topicLabel}`,
          requested: bucket.count,
          available: availInBucket,
          missing: stillNeeded,
        });
        unsatisfiedConstraints.push(
          `Topic "${bucket.topicLabel}" in section "${bucket.section.sectionName}" requires ${bucket.count} eligible questions (short by ${stillNeeded}).`
        );
      } else {
        const prev = missingBySectionMap.get(sectionKey);
        missingBySectionMap.set(sectionKey, {
          bucket: sectionKey,
          requested: bucket.section.questionCount,
          available: pool.filter((q) => candidateMatchesSection(q, bucket.section)).length,
          missing: (prev?.missing ?? 0) + stillNeeded,
        });
        unsatisfiedConstraints.push(
          `Section "${sectionKey}" short by ${stillNeeded} eligible question(s) under remaining difficulty budgets.`
        );
      }
    }
  }

  const missingByDifficulty: MockShortfallItem[] = [];
  for (const diff of ['easy', 'medium', 'difficult'] as const) {
    const req = blueprint.difficultyDistribution[diff];
    const rem = remainingDifficulty[diff];
    if (rem > 0) {
      missingByDifficulty.push({
        bucket: diff,
        requested: req,
        available: pool.filter((q) => q.difficulty === diff).length,
        missing: rem,
      });
      unsatisfiedConstraints.push(`Difficulty "${diff}" is short by ${rem} eligible question(s).`);
    }
  }

  const selectedOrdered: SelectedMockQuestion[] = [];
  let runningNum = 1;
  for (const sec of blueprint.sectionsConfig) {
    const items = picksBySection.get(sec.sectionName) ?? [];
    for (const item of items) {
      selectedOrdered.push({
        ...item,
        questionNumber: runningNum,
      });
      runningNum += 1;
    }
  }

  if (
    unsatisfiedConstraints.length > 0 ||
    selectedOrdered.length !== blueprint.totalQuestions
  ) {
    return {
      ok: false,
      seed,
      excludedRecentQuestionIds: Array.from(recentSet),
      diagnostics: {
        requestedQuestionCount: blueprint.totalQuestions,
        selectedQuestionCount: selectedOrdered.length,
        excludedRecentCount: recentSet.size,
        missingBySection: Array.from(missingBySectionMap.values()),
        missingByTopic,
        missingByDifficulty,
        unsatisfiedConstraints,
      },
    };
  }

  return {
    ok: true,
    seed,
    requestedQuestionCount: blueprint.totalQuestions,
    selectedQuestionCount: selectedOrdered.length,
    reusedRecentCount: selectedOrdered.filter((q) => q.wasRecentlyUsed).length,
    excludedRecentQuestionIds: Array.from(recentSet),
    selectedQuestions: selectedOrdered,
  };
}

export function transitionGeneratedMockLifecycle(params: {
  readonly paper: Pick<
    GeneratedMockPaperRecord,
    'id' | 'lifecycleStatus' | 'preparedBy' | 'questionCount'
  >;
  readonly action: MockPaperLifecycleAction;
  readonly actor: AdminPrincipal;
  readonly reviewNotes?: string | null;
}): {
  readonly nextStatus: PaperLifecycleStatus;
  readonly expectedPreviousStatus: PaperLifecycleStatus;
  readonly reviewNotes: string | null;
} {
  const { paper, action, actor } = params;
  const notes = params.reviewNotes?.trim() || null;
  const prev = paper.lifecycleStatus;

  if (action === 'submit_for_review') {
    assertStaffCapability(actor, 'generate_mock_papers');
    if (prev !== 'draft') {
      throw new InvalidLifecycleTransitionError(
        `Cannot submit mock paper for review from "${prev}".`
      );
    }
    return { nextStatus: 'in_review', expectedPreviousStatus: prev, reviewNotes: notes };
  }

  if (action === 'approve') {
    assertStaffCapability(actor, 'review_mock_papers');
    if (prev !== 'in_review') {
      throw new InvalidLifecycleTransitionError(`Cannot approve mock paper from "${prev}".`);
    }
    if (!paper.preparedBy || paper.preparedBy === actor.id) {
      throw new FourEyesViolationError(
        'Four-eyes approval requires a reviewer distinct from the mock preparer.'
      );
    }
    if (paper.questionCount <= 0) {
      throw new InvalidAdminInputError('Cannot approve a generated mock with zero questions.');
    }
    return { nextStatus: 'approved', expectedPreviousStatus: prev, reviewNotes: notes };
  }

  if (action === 'reject') {
    assertStaffCapability(actor, 'review_mock_papers');
    if (prev !== 'in_review') {
      throw new InvalidLifecycleTransitionError(`Cannot reject mock paper from "${prev}".`);
    }
    if (!notes) {
      throw new InvalidAdminInputError('Rejection requires reviewNotes explaining the reason.');
    }
    return { nextStatus: 'rejected', expectedPreviousStatus: prev, reviewNotes: notes };
  }

  if (action === 'return_to_draft') {
    assertStaffCapability(actor, 'generate_mock_papers');
    if (prev !== 'rejected') {
      throw new InvalidLifecycleTransitionError(`Cannot return mock paper to draft from "${prev}".`);
    }
    return { nextStatus: 'draft', expectedPreviousStatus: prev, reviewNotes: notes };
  }

  if (action === 'publish') {
    assertStaffCapability(actor, 'publish_mock_papers');
    if (prev !== 'approved') {
      throw new InvalidLifecycleTransitionError(
        `Mock paper must be "approved" before publishing (current: "${prev}").`
      );
    }
    return { nextStatus: 'published', expectedPreviousStatus: prev, reviewNotes: notes };
  }

  assertStaffCapability(actor, 'archive_mock_papers');
  if (prev !== 'published') {
    throw new InvalidLifecycleTransitionError(
      `Only published mock papers can be archived (current: "${prev}").`
    );
  }
  return { nextStatus: 'archived', expectedPreviousStatus: prev, reviewNotes: notes };
}

const DISPLAY_LABELS = ['A', 'B', 'C', 'D'] as const;

export function resolveOptionDisplayLabel(
  canonicalOptionId: string | null | undefined,
  displayedOptionOrder: readonly string[] | null | undefined
): string | null {
  if (!canonicalOptionId) return null;
  if (!displayedOptionOrder || displayedOptionOrder.length === 0) {
    return canonicalOptionId;
  }
  const idx = displayedOptionOrder.indexOf(canonicalOptionId);
  if (idx < 0 || idx >= DISPLAY_LABELS.length) {
    return canonicalOptionId;
  }
  return DISPLAY_LABELS[idx]!;
}
