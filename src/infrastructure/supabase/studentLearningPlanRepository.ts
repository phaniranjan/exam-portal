import 'server-only';
import { createPrivilegedServiceRoleClient } from '@/lib/supabaseServer';
import {
  StudentLearningPlanService,
  type CurriculumSubjectCandidateSummary,
  type LearningPlanExamRecord,
  type LearningPlanPaperActionRecord,
  type LearningPlanPracticeSubjectSummary,
  type StudentLearningPlanRepository,
} from '@/src/application/services/studentLearningPlanService';
import { createStudentSubjectAnalyticsServiceForUser } from '@/src/infrastructure/supabase/studentSubjectAnalyticsRepository';
import { AttemptOwnershipError } from '@/src/domain/attempts';

const PUBLIC_EXAM_COLS = 'id, slug, name, target_classes';

function normalizePaperOrigin(
  raw: unknown
): 'GENERATED_MOCK' | 'HISTORICAL_OFFICIAL' | null {
  if (raw === 'GENERATED_MOCK' || raw === 'HISTORICAL_OFFICIAL') {
    return raw;
  }
  return null;
}

export class SupabaseStudentLearningPlanRepository implements StudentLearningPlanRepository {
  private readonly normalizedActorUserId: string;

  constructor(actorUserId: string) {
    const trimmed = actorUserId?.trim() ?? '';
    if (!trimmed) {
      throw new Error(
        'Authenticated actorUserId is required for student learning plan repository.'
      );
    }
    this.normalizedActorUserId = trimmed;
  }

  async getExamBySlug(examSlug: string): Promise<LearningPlanExamRecord | null> {
    const normalizedSlug = examSlug.trim().toLowerCase();
    const supabase = createPrivilegedServiceRoleClient({
      authorizedBy: 'authenticated_owner',
      reason: 'Resolve supported exam metadata for authenticated student learning plan',
      actorId: this.normalizedActorUserId,
    });

    const { data, error } = await supabase
      .from('exams')
      .select(PUBLIC_EXAM_COLS)
      .eq('slug', normalizedSlug)
      .maybeSingle();

    if (error) {
      throw new Error(`Failed to load exam metadata: ${error.message}`);
    }
    if (!data) {
      return null;
    }

    const row = data as unknown as Record<string, unknown>;
    return {
      id: String(row.id),
      slug: String(row.slug),
      name: String(row.name),
      targetClasses: Array.isArray(row.target_classes)
        ? row.target_classes.map((v) => Number(v)).filter((n) => Number.isFinite(n))
        : [],
    };
  }

  async listActiveCurriculumSubjectAvailability(query: {
    studentUserId: string;
    examSlug: string;
    targetClass: 6 | 9;
  }): Promise<readonly CurriculumSubjectCandidateSummary[]> {
    if (query.studentUserId.trim() !== this.normalizedActorUserId) {
      throw new AttemptOwnershipError(
        'Authenticated repository actor cannot read learning plan availability for another student.'
      );
    }

    // Security boundary: service_role holds BYPASSRLS (auth.uid() is normally NULL).
    // Student isolation is enforced by the authenticated route + actorUserId check above.
    const supabase = createPrivilegedServiceRoleClient({
      authorizedBy: 'authenticated_owner',
      reason:
        'Read aggregate published subject availability and student freshness counts without exposing question IDs or answer keys',
      actorId: this.normalizedActorUserId,
    });

    const { data, error } = await supabase.rpc('get_student_learning_plan_subject_context', {
      p_student_user_id: this.normalizedActorUserId,
      p_exam_slug: query.examSlug,
      p_target_class: query.targetClass,
    });

    if (error) {
      throw new Error(`Failed to fetch curriculum subject availability: ${error.message}`);
    }

    return ((data ?? []) as unknown as Array<Record<string, unknown>>).map((row) => ({
      subjectId: String(row.subject_id),
      subjectSlug: String(row.subject_slug),
      subjectName: String(row.subject_name),
      displayOrder: Number(row.display_order ?? 1),
      eligiblePublishedQuestionsCount: Number(row.eligible_published_questions_count ?? 0),
      freshQuestionsCount: Number(row.fresh_questions_count ?? 0),
    }));
  }

  async listPublishedPaperActions(query: {
    examSlug: string;
    targetClass: 6 | 9;
  }): Promise<readonly LearningPlanPaperActionRecord[]> {
    const supabase = createPrivilegedServiceRoleClient({
      authorizedBy: 'authenticated_owner',
      reason: 'Read published student-visible mock/practice paper actions by subject',
      actorId: this.normalizedActorUserId,
    });

    const { data, error } = await supabase.rpc('list_learning_plan_paper_actions', {
      p_exam_slug: query.examSlug,
      p_target_class: query.targetClass,
    });

    if (error) {
      throw new Error(`Failed to fetch published learning plan paper actions: ${error.message}`);
    }

    const mapped: LearningPlanPaperActionRecord[] = [];
    for (const row of (data ?? []) as unknown as Array<Record<string, unknown>>) {
      const origin = normalizePaperOrigin(row.paper_origin);
      if (!origin) continue;
      mapped.push({
        subjectId: String(row.subject_id),
        paperId: String(row.paper_id),
        paperTitle: String(row.paper_title),
        paperOrigin: origin,
        subjectQuestionCount: Number(row.subject_question_count ?? 0),
        totalQuestionCount: Number(row.total_question_count ?? 0),
        durationMinutes: Number(row.duration_minutes ?? 60),
      });
    }
    return mapped;
  }

  async listCompletedPracticeSummary(query: {
    studentUserId: string;
    examSlug: string;
    targetClass: 6 | 9;
  }): Promise<readonly LearningPlanPracticeSubjectSummary[]> {
    if (query.studentUserId.trim() !== this.normalizedActorUserId) {
      throw new AttemptOwnershipError(
        'Authenticated repository actor cannot read learning plan practice summary for another student.'
      );
    }

    const supabase = createPrivilegedServiceRoleClient({
      authorizedBy: 'authenticated_owner',
      reason: 'Read evaluated subject practice session aggregates for learning plan priority updates',
      actorId: this.normalizedActorUserId,
    });

    const { data, error } = await supabase.rpc('get_student_learning_plan_practice_summary', {
      p_student_user_id: this.normalizedActorUserId,
      p_exam_slug: query.examSlug,
      p_target_class: query.targetClass,
    });

    if (error) {
      throw new Error(`Failed to fetch learning plan practice summary: ${error.message}`);
    }

    return ((data ?? []) as unknown as Array<Record<string, unknown>>).map((row) => ({
      subjectId: String(row.subject_id),
      completedSessionsCount: Number(row.completed_sessions_count ?? 0),
      answeredQuestions: Number(row.answered_questions ?? 0),
      correctCount: Number(row.correct_count ?? 0),
      incorrectCount: Number(row.incorrect_count ?? 0),
      unansweredCount: Number(row.unanswered_count ?? 0),
      marksObtained: Number(row.marks_obtained ?? 0),
      totalMarksAvailable: Number(row.total_marks_available ?? 0),
      scorePercentageSum: Number(row.score_percentage_sum ?? 0),
    }));
  }
}

export function createStudentLearningPlanServiceForUser(
  actorUserId: string
): StudentLearningPlanService {
  return new StudentLearningPlanService(
    new SupabaseStudentLearningPlanRepository(actorUserId),
    createStudentSubjectAnalyticsServiceForUser(actorUserId)
  );
}
