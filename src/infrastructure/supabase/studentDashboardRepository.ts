import 'server-only';
import {
  createPrivilegedServiceRoleClient,
  createPublicServerSupabaseClient,
} from '@/lib/supabaseServer';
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

    const { data, error } = await supabase.rpc('list_published_paper_summaries');
    if (error) {
      throw new Error(`Failed to fetch published paper summaries: ${error.message}`);
    }

    return ((data ?? []) as unknown as Array<Record<string, unknown>>).map((row) => ({
      id: String(row.id),
      examId: String(row.exam_id),
      examSlug: row.exam_slug ? String(row.exam_slug) : null,
      examName: row.exam_name ? String(row.exam_name) : null,
      title: String(row.title),
      year: Number(row.year),
      targetClass: Number(row.target_class),
      durationMinutes: Number(row.duration_minutes),
      totalMarks: Number(row.total_marks),
      sections: Array.isArray(row.sections) ? row.sections.map(String) : [],
      isPublished: Boolean(row.is_published),
      questionCount: Number(row.question_count ?? 0),
    }));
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
