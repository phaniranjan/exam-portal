import 'server-only';
import {
  createPrivilegedServiceRoleClient,
  createPublicServerSupabaseClient,
} from '@/lib/supabaseServer';
import type { StudentMockLanguageCode } from '@/src/application/dto/studentMocks';
import {
  StudentMocksService,
  type PublishedGeneratedMockRecord,
  type StudentMockAttemptSummaryRecord,
  type StudentMockEvaluationSummaryRecord,
  type StudentMocksRepository,
} from '@/src/application/services/studentMocksService';
import { AttemptOwnershipError } from '@/src/domain/attempts';

const MOCK_ATTEMPT_PROGRESS_COLUMNS =
  'id, user_id, paper_id, status, started_at, expires_at, submitted_at, evaluated_at, responses, last_sync_version';

const MOCK_EVALUATION_SUMMARY_COLUMNS =
  'id, attempt_id, total_score, max_score, percentage, accuracy, evaluated_at';

function normalizeLanguageCode(raw: unknown): StudentMockLanguageCode {
  if (raw === 'hi' || raw === 'bilingual_en_hi') {
    return raw;
  }
  return 'en';
}

export class SupabaseStudentMocksRepository implements StudentMocksRepository {
  async listPublishedGeneratedMocks(): Promise<readonly PublishedGeneratedMockRecord[]> {
    const supabase = createPublicServerSupabaseClient();
    if (!supabase) {
      throw new Error('Mock catalog client could not be initialized.');
    }

    const { data, error } = await supabase.rpc('list_published_mock_summaries');
    if (error) {
      throw new Error(`Failed to fetch published mock summaries: ${error.message}`);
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
      languageCode: normalizeLanguageCode(row.language_code),
      shuffleQuestions: Boolean(row.shuffle_questions),
      shuffleOptions: Boolean(row.shuffle_options),
      negativeMarkingEnabled: Boolean(row.negative_marking_enabled),
      paperOrigin: 'GENERATED_MOCK',
      isPublished: Boolean(row.is_published),
      isStudentVisible: true,
      publishedAt: row.published_at ? String(row.published_at) : null,
      questionCount: Number(row.question_count ?? 0),
    }));
  }

  async listStudentAttemptsForPapers(
    studentUserId: string,
    paperIds: readonly string[]
  ): Promise<readonly StudentMockAttemptSummaryRecord[]> {
    const normalizedId = studentUserId?.trim();
    if (!normalizedId) {
      throw new Error('Authenticated studentUserId is required to query mock progress.');
    }
    if (paperIds.length === 0) {
      return [];
    }

    const supabase = createPrivilegedServiceRoleClient({
      authorizedBy: 'authenticated_owner',
      reason: 'Read authenticated student attempts for published mock listing progress',
      actorId: normalizedId,
    });

    const { data, error } = await supabase
      .from('user_attempts')
      .select(MOCK_ATTEMPT_PROGRESS_COLUMNS)
      .eq('user_id', normalizedId)
      .in('paper_id', [...paperIds])
      .order('started_at', { ascending: false });

    if (error) {
      throw new Error(`Failed to query student mock attempts: ${error.message}`);
    }

    const rows = (data ?? []) as unknown as Array<Record<string, unknown>>;
    for (const row of rows) {
      const ownerId = row.user_id ? String(row.user_id) : null;
      if (!ownerId || ownerId !== normalizedId) {
        throw new AttemptOwnershipError('Attempt row ownership mismatch detected.');
      }
    }

    return rows.map((row) => ({
      id: String(row.id),
      userId: row.user_id ? String(row.user_id) : null,
      paperId: String(row.paper_id),
      status: String(row.status),
      startedAt: row.started_at ? String(row.started_at) : null,
      expiresAt: row.expires_at ? String(row.expires_at) : null,
      submittedAt: row.submitted_at ? String(row.submitted_at) : null,
      evaluatedAt: row.evaluated_at ? String(row.evaluated_at) : null,
      responses:
        row.responses && typeof row.responses === 'object' && !Array.isArray(row.responses)
          ? (row.responses as Record<string, string>)
          : {},
      lastSyncVersion: Number(row.last_sync_version ?? 0),
    }));
  }

  async listCurrentEvaluationsForAttempts(
    attemptIds: readonly string[],
    studentUserId?: string
  ): Promise<readonly StudentMockEvaluationSummaryRecord[]> {
    if (attemptIds.length === 0) {
      return [];
    }

    const supabase = createPrivilegedServiceRoleClient({
      authorizedBy: 'authenticated_owner',
      reason: 'Read current evaluation summaries for authenticated student mock attempts',
      actorId: studentUserId?.trim() || attemptIds[0]!,
    });

    const { data, error } = await supabase
      .from('attempt_evaluations')
      .select(MOCK_EVALUATION_SUMMARY_COLUMNS)
      .eq('is_current', true)
      .in('attempt_id', [...attemptIds])
      .order('evaluated_at', { ascending: false });

    if (error) {
      throw new Error(`Failed to query mock evaluation summaries: ${error.message}`);
    }

    return ((data ?? []) as unknown as Array<Record<string, unknown>>).map((row) => ({
      id: String(row.id),
      attemptId: String(row.attempt_id),
      totalScore: Number(row.total_score ?? 0),
      maxScore: Number(row.max_score ?? 0),
      percentage: Number(row.percentage ?? 0),
      accuracy: Number(row.accuracy ?? 0),
      evaluatedAt: String(row.evaluated_at),
    }));
  }
}

export function createStudentMocksService(): StudentMocksService {
  return new StudentMocksService(new SupabaseStudentMocksRepository());
}
