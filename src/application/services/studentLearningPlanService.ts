import type { StudentPrincipalDto } from '@/src/application/dto/studentAuth';
import type {
  LearningPriorityStatus,
  LearningPriorityTier,
  LearningRecommendationCode,
  LearningPlanSubjectEvidenceDto,
  RecommendedPaperActionDto,
  StudentLearningPlanPrioritiesDto,
  SubjectLearningPriorityDto,
} from '@/src/application/dto/studentLearningPlan';
import type { StudentSubjectAnalyticsDto } from '@/src/application/dto/studentSubjectAnalytics';
import { StudentAuthForbiddenError } from '@/src/application/services/studentAuthService';
import {
  evaluateWeakSubjectStatus,
  type StudentSubjectAnalyticsFilterInput,
  WEAK_SUBJECT_THRESHOLDS,
} from '@/src/application/services/studentSubjectAnalyticsService';

export const LEARNING_PLAN_FRESHNESS_BASIS =
  'Questions in published subject pool not present in the student’s persisted evaluated history (attempt_evaluation_items and student_practice_session_items); browser-only /practice scratchpads are excluded.';

const EXAM_SLUG_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/i;
const MAX_PAPER_ACTIONS_PER_SUBJECT = 3;

export class InvalidLearningPlanRequestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidLearningPlanRequestError';
  }
}

export class LearningPlanUnsupportedExamError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LearningPlanUnsupportedExamError';
  }
}

export class LearningPlanExamClassMismatchError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LearningPlanExamClassMismatchError';
  }
}

export interface LearningPlanExamRecord {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
  readonly targetClasses: readonly number[];
}

export interface CurriculumSubjectCandidateSummary {
  readonly subjectId: string;
  readonly subjectSlug: string;
  readonly subjectName: string;
  readonly displayOrder: number;
  readonly eligiblePublishedQuestionsCount: number;
  readonly freshQuestionsCount: number;
}

export interface LearningPlanPaperActionRecord {
  readonly subjectId: string;
  readonly paperId: string;
  readonly paperTitle: string;
  readonly paperOrigin: 'GENERATED_MOCK' | 'HISTORICAL_OFFICIAL';
  readonly subjectQuestionCount: number;
  readonly totalQuestionCount: number;
  readonly durationMinutes: number;
}

export interface LearningPlanPracticeSubjectSummary {
  readonly subjectId: string;
  readonly completedSessionsCount: number;
  readonly answeredQuestions: number;
  readonly correctCount: number;
  readonly incorrectCount: number;
  readonly unansweredCount: number;
  readonly marksObtained: number;
  readonly totalMarksAvailable: number;
  readonly scorePercentageSum: number;
}

export interface StudentLearningPlanRepository {
  getExamBySlug(examSlug: string): Promise<LearningPlanExamRecord | null>;
  listActiveCurriculumSubjectAvailability(query: {
    studentUserId: string;
    examSlug: string;
    targetClass: 6 | 9;
  }): Promise<readonly CurriculumSubjectCandidateSummary[]>;
  listPublishedPaperActions(query: {
    examSlug: string;
    targetClass: 6 | 9;
  }): Promise<readonly LearningPlanPaperActionRecord[]>;
  listCompletedPracticeSummary?(query: {
    studentUserId: string;
    examSlug: string;
    targetClass: 6 | 9;
  }): Promise<readonly LearningPlanPracticeSubjectSummary[]>;
}

export interface SubjectAnalyticsReader {
  getSubjectAnalytics(
    student: StudentPrincipalDto,
    filters?: StudentSubjectAnalyticsFilterInput
  ): Promise<StudentSubjectAnalyticsDto>;
}

export interface LearningPrioritiesRequestInput {
  readonly examSlug?: string;
  readonly targetClass?: 6 | 9;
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

function resolveStatusOrder(status: LearningPriorityStatus): number {
  if (status === 'NEEDS_ATTENTION') return 0;
  if (status === 'INSUFFICIENT_DATA') return 1;
  return 2;
}

function toPriorityTier(status: LearningPriorityStatus): LearningPriorityTier {
  if (status === 'NEEDS_ATTENTION') return 'HIGH';
  if (status === 'INSUFFICIENT_DATA') return 'MEDIUM';
  return 'LOW';
}

function mapPaperAction(record: LearningPlanPaperActionRecord): RecommendedPaperActionDto {
  const isMock = record.paperOrigin === 'GENERATED_MOCK';
  return {
    paperId: record.paperId,
    title: record.paperTitle,
    paperOrigin: record.paperOrigin,
    actionType: isMock ? 'START_MOCK' : 'PRACTICE_PAPER',
    href: isMock ? `/mocks/${record.paperId}` : `/practice/${record.paperId}`,
    subjectQuestionCount: Math.max(0, Math.floor(record.subjectQuestionCount)),
    totalQuestionCount: Math.max(0, Math.floor(record.totalQuestionCount)),
    durationMinutes: Math.max(1, Math.floor(record.durationMinutes)),
  };
}

function compareSubjectPriorities(
  a: Omit<SubjectLearningPriorityDto, 'priorityRank'>,
  b: Omit<SubjectLearningPriorityDto, 'priorityRank'>
): number {
  const rankDiff = resolveStatusOrder(a.status) - resolveStatusOrder(b.status);
  if (rankDiff !== 0) return rankDiff;

  if (a.status === 'NEEDS_ATTENTION' && b.status === 'NEEDS_ATTENTION') {
    const aAcc = a.evidence?.accuracyPercentage ?? 0;
    const bAcc = b.evidence?.accuracyPercentage ?? 0;
    if (aAcc !== bAcc) return aAcc - bAcc;

    const aScore = a.evidence?.scorePercentage ?? 0;
    const bScore = b.evidence?.scorePercentage ?? 0;
    if (aScore !== bScore) return aScore - bScore;

    const aAns = a.evidence?.answeredQuestions ?? 0;
    const bAns = b.evidence?.answeredQuestions ?? 0;
    if (aAns !== bAns) return bAns - aAns;
  } else if (a.status === 'INSUFFICIENT_DATA' && b.status === 'INSUFFICIENT_DATA') {
    const aAtt = a.evidence?.completedAttempts ?? 0;
    const bAtt = b.evidence?.completedAttempts ?? 0;
    if (aAtt !== bAtt) return aAtt - bAtt;

    const aAns = a.evidence?.answeredQuestions ?? 0;
    const bAns = b.evidence?.answeredQuestions ?? 0;
    if (aAns !== bAns) return aAns - bAns;
  } else if (a.status === 'ON_TRACK' && b.status === 'ON_TRACK') {
    const aAcc = a.evidence?.accuracyPercentage ?? 0;
    const bAcc = b.evidence?.accuracyPercentage ?? 0;
    if (aAcc !== bAcc) return aAcc - bAcc;

    const aScore = a.evidence?.scorePercentage ?? 0;
    const bScore = b.evidence?.scorePercentage ?? 0;
    if (aScore !== bScore) return aScore - bScore;
  }

  if (a.displayOrder !== b.displayOrder) {
    return a.displayOrder - b.displayOrder;
  }
  return a.subjectSlug.localeCompare(b.subjectSlug);
}

/**
 * Pure deterministic Learning Priorities builder joining active curriculum subjects,
 * Phase 3.3.2 evaluated subject analytics, aggregate published question availability,
 * and valid paper actions without introducing non-deterministic predictions.
 */
export function buildStudentLearningPlanPriorities(input: {
  readonly student: StudentPrincipalDto;
  readonly exam: LearningPlanExamRecord;
  readonly targetClass: 6 | 9;
  readonly curriculumSubjects: readonly CurriculumSubjectCandidateSummary[];
  readonly subjectAnalytics: StudentSubjectAnalyticsDto;
  readonly paperActions: readonly LearningPlanPaperActionRecord[];
  readonly practiceSummaries?: readonly LearningPlanPracticeSubjectSummary[];
  readonly nowIso: string;
}): StudentLearningPlanPrioritiesDto {
  const analyticsBySubjectId = new Map<
    string,
    StudentSubjectAnalyticsDto['subjects'][number]
  >();
  let excludedLegacySubjectsCount = 0;

  for (const subj of input.subjectAnalytics.subjects) {
    if (subj.subjectId === 'legacy:unattributed' || subj.subjectSlug === 'legacy-unattributed') {
      excludedLegacySubjectsCount += 1;
      continue;
    }
    analyticsBySubjectId.set(subj.subjectId, subj);
  }

  const practiceBySubjectId = new Map<string, LearningPlanPracticeSubjectSummary>();
  for (const p of input.practiceSummaries ?? []) {
    if (p.completedSessionsCount > 0) {
      practiceBySubjectId.set(p.subjectId, p);
    }
  }

  const actionsBySubjectId = new Map<string, LearningPlanPaperActionRecord[]>();
  for (const action of input.paperActions) {
    if (action.subjectQuestionCount <= 0 || action.totalQuestionCount <= 0) {
      continue;
    }
    const list = actionsBySubjectId.get(action.subjectId) ?? [];
    list.push(action);
    actionsBySubjectId.set(action.subjectId, list);
  }

  const unsorted: Array<Omit<SubjectLearningPriorityDto, 'priorityRank'>> = [];
  let needsAttentionCount = 0;
  let insufficientDataCount = 0;
  let onTrackCount = 0;
  let untouchedSubjectsCount = 0;

  for (const curriculum of input.curriculumSubjects) {
    const stats = analyticsBySubjectId.get(curriculum.subjectId);
    const practice = practiceBySubjectId.get(curriculum.subjectId);
    const eligibleCount = Math.max(0, Math.floor(curriculum.eligiblePublishedQuestionsCount));
    const freshCount = Math.max(
      0,
      Math.min(eligibleCount, Math.floor(curriculum.freshQuestionsCount))
    );

    const mockCompleted = stats?.completedAttemptsCount ?? 0;
    const practiceCompleted = practice?.completedSessionsCount ?? 0;
    const combinedCompleted = mockCompleted + practiceCompleted;

    const mockTotalQ = stats?.totalQuestions ?? 0;
    const practiceTotalQ =
      (practice?.correctCount ?? 0) +
      (practice?.incorrectCount ?? 0) +
      (practice?.unansweredCount ?? 0);
    const combinedTotalQ = mockTotalQ + practiceTotalQ;

    const mockAnswered = stats?.answeredQuestions ?? 0;
    const practiceAnswered = practice?.answeredQuestions ?? 0;
    const combinedAnswered = mockAnswered + practiceAnswered;

    const combinedCorrect = (stats?.correctCount ?? 0) + (practice?.correctCount ?? 0);
    const combinedAccuracy =
      practiceCompleted <= 0
        ? (stats?.accuracyPercentage ?? 0)
        : combinedAnswered > 0
          ? Math.round((combinedCorrect / combinedAnswered) * 10000) / 100
          : 0;
    const combinedAvgScore =
      practiceCompleted <= 0
        ? (stats?.averageScorePercentage ?? 0)
        : mockCompleted <= 0
          ? Math.round((practice!.scorePercentageSum / practiceCompleted) * 100) / 100
          : Math.round(
              ((mockCompleted * (stats?.averageScorePercentage ?? 0) +
                practice!.scorePercentageSum) /
                combinedCompleted) *
                100
            ) / 100;

    const rawActions = actionsBySubjectId.get(curriculum.subjectId) ?? [];
    const seenActionKeys = new Set<string>();
    const recommendedPaperActions: RecommendedPaperActionDto[] = [];

    if (eligibleCount > 0) {
      for (const act of rawActions) {
        const mapped = mapPaperAction(act);
        const dedupKey = `${mapped.actionType}:${mapped.paperId}`;
        if (seenActionKeys.has(dedupKey)) continue;
        seenActionKeys.add(dedupKey);
        recommendedPaperActions.push(mapped);
        if (recommendedPaperActions.length >= MAX_PAPER_ACTIONS_PER_SUBJECT) {
          break;
        }
      }
    }

    let status: LearningPriorityStatus;
    let recommendationCode: LearningRecommendationCode;
    let recommendationLabel: string;
    let reason: string;
    let hasBaseline: boolean;
    let evidence: LearningPlanSubjectEvidenceDto | null;

    if (combinedCompleted <= 0) {
      status = 'INSUFFICIENT_DATA';
      recommendationCode = 'NO_BASELINE';
      recommendationLabel = 'No baseline yet';
      hasBaseline = false;
      evidence = null;
      untouchedSubjectsCount += 1;
      insufficientDataCount += 1;
      reason =
        eligibleCount > 0
          ? 'You have not attempted this subject yet. Complete an initial practice set or mock test to establish a performance baseline.'
          : 'You have not attempted this subject yet, and no eligible published practice questions are currently available.';
    } else {
      const weakAssessment = evaluateWeakSubjectStatus({
        subjectId: curriculum.subjectId,
        completedAttemptsCount: combinedCompleted,
        totalQuestions: combinedTotalQ,
        answeredQuestions: combinedAnswered,
        accuracyPercentage: combinedAccuracy,
        averageScorePercentage: combinedAvgScore,
      });

      evidence = {
        completedAttempts: combinedCompleted,
        answeredQuestions: combinedAnswered,
        accuracyPercentage: combinedAccuracy,
        scorePercentage: combinedAvgScore,
      };

      if (weakAssessment.status === 'needs_improvement') {
        status = 'NEEDS_ATTENTION';
        recommendationCode = 'WEAK_SUBJECT';
        recommendationLabel = 'Needs attention';
        hasBaseline = true;
        needsAttentionCount += 1;
        const baseReason =
          weakAssessment.reason ??
          `Accuracy (${combinedAccuracy}%) or average score (${combinedAvgScore}%) is below target thresholds.`;
        reason =
          eligibleCount > 0
            ? baseReason
            : `${baseReason} No eligible published practice questions are currently available for additional practice.`;
      } else if (weakAssessment.status === 'on_track') {
        status = 'ON_TRACK';
        recommendationCode = 'ON_TRACK';
        recommendationLabel = 'On track';
        hasBaseline = true;
        onTrackCount += 1;
        reason = `Accuracy (${combinedAccuracy}%) and average score (${combinedAvgScore}%) meet target readiness thresholds (accuracy ${WEAK_SUBJECT_THRESHOLDS.accuracyThreshold}%+, score ${WEAK_SUBJECT_THRESHOLDS.scorePercentageThreshold}%+).`;
      } else {
        status = 'INSUFFICIENT_DATA';
        recommendationCode = 'INSUFFICIENT_EVIDENCE';
        recommendationLabel = 'Insufficient data';
        hasBaseline = false;
        insufficientDataCount += 1;
        reason = `Completed ${combinedCompleted} ${combinedCompleted === 1 ? 'attempt' : 'attempts'} with ${combinedAnswered} answered ${combinedAnswered === 1 ? 'question' : 'questions'}; at least ${WEAK_SUBJECT_THRESHOLDS.minCompletedAttempts} completed attempts and ${WEAK_SUBJECT_THRESHOLDS.minAnsweredQuestions} answered questions (excluding skipped items) are required before classification.`;
      }
    }

    unsorted.push({
      priorityTier: toPriorityTier(status),
      subjectId: curriculum.subjectId,
      subjectSlug: curriculum.subjectSlug,
      subjectName: curriculum.subjectName,
      displayOrder: curriculum.displayOrder,
      status,
      recommendationCode,
      recommendationLabel,
      reason,
      hasBaseline,
      evidence,
      availability: {
        eligiblePublishedQuestionsCount: eligibleCount,
        freshQuestionsCount: freshCount,
      },
      recommendedPaperActions,
    });
  }

  unsorted.sort(compareSubjectPriorities);

  const subjects: SubjectLearningPriorityDto[] = unsorted.map((item, idx) => ({
    ...item,
    priorityRank: idx + 1,
  }));

  return {
    serverTime: input.nowIso,
    profile: {
      id: input.student.id,
      displayName: input.student.displayName,
      targetClass: input.targetClass,
    },
    exam: {
      id: input.exam.id,
      slug: input.exam.slug,
      name: input.exam.name,
      targetClass: input.targetClass,
    },
    populationScope: {
      includesAllActiveCurriculumSubjects: true,
      excludedLegacyUnattributedSubjects: excludedLegacySubjectsCount > 0,
      excludedLegacySubjectsCount,
      freshnessBasis: LEARNING_PLAN_FRESHNESS_BASIS,
    },
    thresholds: WEAK_SUBJECT_THRESHOLDS,
    summary: {
      totalSubjects: subjects.length,
      needsAttentionCount,
      insufficientDataCount,
      onTrackCount,
      untouchedSubjectsCount,
    },
    subjects,
  };
}

export class StudentLearningPlanService {
  constructor(
    private readonly repo: StudentLearningPlanRepository,
    private readonly analyticsReader: SubjectAnalyticsReader,
    private readonly nowProvider: () => string = () => new Date().toISOString()
  ) {}

  async getLearningPriorities(
    student: StudentPrincipalDto,
    request: LearningPrioritiesRequestInput
  ): Promise<StudentLearningPlanPrioritiesDto> {
    assertActiveStudentPrincipal(student);

    const requestedClass = request.targetClass ?? null;
    if (requestedClass !== null && requestedClass !== 6 && requestedClass !== 9) {
      throw new InvalidLearningPlanRequestError('targetClass must be 6 or 9.');
    }

    if (
      student.targetClass !== null &&
      requestedClass !== null &&
      requestedClass !== student.targetClass
    ) {
      throw new StudentAuthForbiddenError(
        `Students registered for Class ${student.targetClass} cannot access Class ${requestedClass} learning plans.`
      );
    }

    const effectiveClass = student.targetClass ?? requestedClass;
    if (effectiveClass !== 6 && effectiveClass !== 9) {
      throw new InvalidLearningPlanRequestError(
        'A valid student target class (6 or 9) is required to build a learning plan.'
      );
    }

    const rawExamSlug = request.examSlug?.trim() ?? '';
    if (!rawExamSlug) {
      throw new InvalidLearningPlanRequestError('examSlug query parameter is required.');
    }
    if (!EXAM_SLUG_REGEX.test(rawExamSlug)) {
      throw new InvalidLearningPlanRequestError('examSlug contains invalid characters.');
    }
    const normalizedExamSlug = rawExamSlug.toLowerCase();

    const exam = await this.repo.getExamBySlug(normalizedExamSlug);
    if (!exam) {
      throw new LearningPlanUnsupportedExamError(
        `Exam "${normalizedExamSlug}" was not found or is not supported.`
      );
    }

    if (!exam.targetClasses.includes(effectiveClass)) {
      throw new LearningPlanExamClassMismatchError(
        `Exam "${exam.slug}" is not offered for Class ${effectiveClass}.`
      );
    }

    const [curriculumSubjects, subjectAnalytics, paperActions, practiceSummaries] = await Promise.all([
      this.repo.listActiveCurriculumSubjectAvailability({
        studentUserId: student.id,
        examSlug: exam.slug,
        targetClass: effectiveClass,
      }),
      this.analyticsReader.getSubjectAnalytics(student, {
        examSlug: exam.slug,
        targetClass: effectiveClass,
      }),
      this.repo.listPublishedPaperActions({
        examSlug: exam.slug,
        targetClass: effectiveClass,
      }),
      this.repo.listCompletedPracticeSummary
        ? this.repo.listCompletedPracticeSummary({
            studentUserId: student.id,
            examSlug: exam.slug,
            targetClass: effectiveClass,
          })
        : Promise.resolve([]),
    ]);

    return buildStudentLearningPlanPriorities({
      student,
      exam,
      targetClass: effectiveClass,
      curriculumSubjects,
      subjectAnalytics,
      paperActions,
      practiceSummaries,
      nowIso: this.nowProvider(),
    });
  }
}
