import 'server-only';
import {
  createPrivilegedServiceRoleClient,
  createPublicServerSupabaseClient,
} from '@/lib/supabaseServer';
import { PUBLIC_EXAM_COLUMNS, PUBLIC_TEST_PAPER_COLUMNS } from '@/src/application/dto/exam';
import {
  StudentDashboardService,
  type StudentDashboardAttemptRecord,
  type StudentDashboardPaperRecord,
  type StudentDashboardRepository,
} from '@/src/application/services/studentDashboardService';

const ATTEMPT_RECOVERY_COLUMNS =
  'id, user_id, paper_id, status, started_at, expires_at, responses, last_sync_version';

export class SupabaseStudentDashboardRepository implements StudentDashboardRepository {
  async listPublishedPapersWithExams(): Promise<readonly StudentDashboardPaperRecord[]> {
    const supabase = createPublicServerSupabaseClient();
    if (!supabase) {
      throw new Error('Exam catalog client could not be initialized.');
    }

    const { data: paperRows, error: paperErr } = await supabase
      .from('test_papers')
      .select(PUBLIC_TEST_PAPER_COLUMNS)
      .eq('is_published', true)
      .order('year', { ascending: false });

    if (paperErr) {
      throw new Error(`Failed to fetch published test papers: ${paperErr.message}`);
    }

    if (!paperRows || paperRows.length === 0) {
      return [];
    }

    const typedPapers = paperRows as unknown as Array<{
      id: string;
      exam_id: string;
      title: string;
      year: number;
      target_class: number;
      duration_minutes: number;
      total_marks: number;
      sections: string[] | null;
      is_published: boolean;
    }>;

    const examIds = Array.from(new Set(typedPapers.map((p) => p.exam_id)));
    const paperIds = typedPapers.map((p) => p.id);

    const [{ data: examRows, error: examErr }, { data: questionRefs, error: qErr }] =
      await Promise.all([
        supabase.from('exams').select(PUBLIC_EXAM_COLUMNS).in('id', examIds),
        supabase.from('questions').select('paper_id').in('paper_id', paperIds),
      ]);

    if (examErr) {
      throw new Error(`Failed to fetch exam categories: ${examErr.message}`);
    }
    if (qErr) {
      throw new Error(`Failed to verify exam question counts: ${qErr.message}`);
    }

    const examById = new Map(
      ((examRows ?? []) as unknown as Array<{ id: string; slug: string; name: string }>).map(
        (e) => [e.id, e]
      )
    );

    const questionCounts = new Map<string, number>();
    for (const row of (questionRefs ?? []) as unknown as Array<{ paper_id: string }>) {
      questionCounts.set(row.paper_id, (questionCounts.get(row.paper_id) ?? 0) + 1);
    }

    return typedPapers.map((paper) => {
      const exam = examById.get(paper.exam_id);
      return {
        id: paper.id,
        examId: paper.exam_id,
        examSlug: exam?.slug ?? null,
        examName: exam?.name ?? null,
        title: paper.title,
        year: Number(paper.year),
        targetClass: Number(paper.target_class),
        durationMinutes: Number(paper.duration_minutes),
        totalMarks: Number(paper.total_marks),
        sections: Array.isArray(paper.sections) ? paper.sections : [],
        isPublished: Boolean(paper.is_published),
        questionCount: questionCounts.get(paper.id) ?? 0,
      };
    });
  }

  async listInProgressAttemptsForStudent(
    studentUserId: string
  ): Promise<readonly StudentDashboardAttemptRecord[]> {
    const normalizedId = studentUserId?.trim();
    if (!normalizedId) {
      throw new Error('Authenticated studentUserId is required to query active attempts.');
    }

    const supabase = createPrivilegedServiceRoleClient({
      authorizedBy: 'authenticated_owner',
      reason: 'Read authenticated student in-progress attempts for dashboard recovery',
      actorId: normalizedId,
    });

    const { data, error } = await supabase
      .from('user_attempts')
      .select(ATTEMPT_RECOVERY_COLUMNS)
      .eq('user_id', normalizedId)
      .eq('status', 'IN_PROGRESS')
      .order('started_at', { ascending: false });

    if (error) {
      throw new Error(`Failed to query student in-progress attempts: ${error.message}`);
    }

    return ((data ?? []) as unknown as Array<Record<string, unknown>>).map((row) => ({
      id: String(row.id),
      userId: row.user_id ? String(row.user_id) : null,
      paperId: String(row.paper_id),
      status: String(row.status),
      startedAt: row.started_at ? String(row.started_at) : null,
      expiresAt: row.expires_at ? String(row.expires_at) : null,
      responses:
        row.responses && typeof row.responses === 'object' && !Array.isArray(row.responses)
          ? (row.responses as Record<string, string>)
          : {},
      lastSyncVersion: Number(row.last_sync_version ?? 0),
    }));
  }
}

export function createStudentDashboardService(): StudentDashboardService {
  return new StudentDashboardService(new SupabaseStudentDashboardRepository());
}
