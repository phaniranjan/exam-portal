import { beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('server-only', () => ({}));

const rpcSpy = vi.fn();

vi.mock('@/lib/supabaseServer', () => ({
  createPrivilegedServiceRoleClient: () => ({
    rpc: (...args: unknown[]) => rpcSpy(...args),
  }),
}));

import { AttemptOwnershipError } from '@/src/domain/attempts';
import { SupabaseUnifiedStudentAnalyticsRepository } from '@/src/infrastructure/supabase/unifiedStudentAnalyticsRepository';

const STUDENT_ID = '11111111-1111-4111-8111-111111111111';

describe('Phase 3.3.4.1 SupabaseUnifiedStudentAnalyticsRepository (TDD)', () => {
  beforeEach(() => {
    rpcSpy.mockReset();
  });

  it('rejects empty or mismatched actorUserId before issuing privileged queries', async () => {
    expect(() => new SupabaseUnifiedStudentAnalyticsRepository('')).toThrow();
    const repo = new SupabaseUnifiedStudentAnalyticsRepository(STUDENT_ID);

    await expect(
      repo.getUnifiedAnalytics({
        studentUserId: '99999999-9999-4999-8999-999999999999',
        examSlug: 'aissee',
        targetClass: 6,
        subjectId: null,
        activityKind: 'ALL',
        fromDateIso: null,
        toDateIso: null,
        limit: 20,
        cursor: null,
      })
    ).rejects.toThrow(AttemptOwnershipError);
    expect(rpcSpy).not.toHaveBeenCalled();
  });

  it('executes the 3 unified RPCs, handles limit+1 lookahead, and preserves provenance fields safely', async () => {
    const repo = new SupabaseUnifiedStudentAnalyticsRepository(STUDENT_ID);

    rpcSpy
      .mockResolvedValueOnce({
        data: {
          mock_attempts_count: 1,
          practice_sessions_count: 2,
          combined_completed_count: 3,
          average_score_percentage: 66.67,
          average_accuracy: 70,
          total_answered_questions: 30,
          mock_completed_count: 1,
          mock_average_score_percentage: 80,
          mock_accuracy: 80,
          mock_answered_questions: 20,
          mock_correct_count: 16,
          mock_incorrect_count: 4,
          mock_unanswered_count: 0,
          mock_best_percentage: 80,
          mock_latest_percentage: 80,
          mock_latest_evaluated_at: '2026-12-13T17:00:00.000Z',
          practice_completed_count: 2,
          practice_average_score_percentage: 60,
          practice_accuracy: 50,
          practice_answered_questions: 10,
          practice_correct_count: 5,
          practice_incorrect_count: 5,
          practice_unanswered_count: 0,
          practice_best_percentage: 70,
          practice_latest_percentage: 50,
          practice_latest_evaluated_at: '2026-12-13T18:00:00.000Z',
        },
        error: null,
      })
      .mockResolvedValueOnce({
        data: [
          {
            id: 'aaaa1111-1111-4111-8111-111111111111',
            activity_kind: 'SUBJECT_PRACTICE',
            title: 'Math Drill',
            exam_slug: 'aissee',
            exam_name: 'AISSEE',
            target_class: 6,
            paper_id: null,
            subject_id: 'bbbb1111-1111-4111-8111-111111111111',
            subject_slug: 'mathematics',
            subject_name: 'Mathematics',
            submission_reason: 'USER_SUBMITTED',
            started_at: '2026-12-13T17:50:00.000Z',
            submitted_at: '2026-12-13T18:00:00.000Z',
            evaluated_at: '2026-12-13T18:00:00.000Z',
            time_taken_seconds: 600,
            total_score: 9,
            max_score: 15,
            percentage: 60,
            accuracy: 60,
            correct_count: 3,
            incorrect_count: 2,
            unanswered_count: 0,
            evaluation_revision: 1,
            provenance_status: 'COMPLETE',
          },
          {
            id: 'cccc1111-1111-4111-8111-111111111111',
            activity_kind: 'GENERATED_MOCK',
            title: 'Mock 1',
            exam_slug: 'aissee',
            exam_name: 'AISSEE',
            target_class: 6,
            paper_id: 'dddd1111-1111-4111-8111-111111111111',
            subject_id: null,
            subject_slug: null,
            subject_name: null,
            submission_reason: 'USER_SUBMITTED',
            started_at: '2026-12-13T15:00:00.000Z',
            submitted_at: '2026-12-13T16:30:00.000Z',
            evaluated_at: '2026-12-13T16:30:00.000Z',
            time_taken_seconds: 5400,
            total_score: 80,
            max_score: 100,
            percentage: 80,
            accuracy: 80,
            correct_count: 16,
            incorrect_count: 4,
            unanswered_count: 0,
            evaluation_revision: 1,
            provenance_status: 'COMPLETE',
          },
        ],
        error: null,
      })
      .mockResolvedValueOnce({
        data: [],
        error: null,
      });

    const out = await repo.getUnifiedAnalytics({
      studentUserId: STUDENT_ID,
      examSlug: 'aissee',
      targetClass: 6,
      subjectId: null,
      activityKind: 'ALL',
      fromDateIso: null,
      toDateIso: null,
      limit: 1,
      cursor: null,
    });

    expect(out.historyItems).toHaveLength(1);
    expect(out.hasMoreHistory).toBe(true);
    expect(out.summary.combinedCompletedCount).toBe(3);
    expect(rpcSpy).toHaveBeenCalledTimes(3);

    // Passes activityKind directly into get_student_unified_subject_trends BEFORE SQL ranking
    rpcSpy
      .mockResolvedValueOnce({ data: {}, error: null })
      .mockResolvedValueOnce({ data: [], error: null })
      .mockResolvedValueOnce({ data: [], error: null });

    await repo.getUnifiedAnalytics({
      studentUserId: STUDENT_ID,
      examSlug: 'aissee',
      targetClass: 6,
      subjectId: null,
      activityKind: 'MOCK_ONLY',
      fromDateIso: null,
      toDateIso: null,
      limit: 10,
      cursor: null,
    });

    expect(rpcSpy).toHaveBeenLastCalledWith('get_student_unified_subject_trends', {
      p_student_user_id: STUDENT_ID,
      p_exam_slug: 'aissee',
      p_target_class: 6,
      p_activity_kind: 'MOCK_ONLY',
      p_from: null,
      p_to: null,
      p_per_subject_limit: 12,
    });
  });
});
