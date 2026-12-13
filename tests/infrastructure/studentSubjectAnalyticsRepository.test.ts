import { describe, expect, it, vi } from 'vitest';
vi.mock('server-only', () => ({}));

const rpcSpy = vi.fn();

const rpcResults: Record<string, { data: unknown[] | null; error: { message: string } | null }> = {
  get_student_subject_analytics_summary: { data: [], error: null },
  get_student_subject_trends: { data: [], error: null },
};

vi.mock('@/lib/supabaseServer', () => ({
  createPrivilegedServiceRoleClient: () => ({
    rpc: (fnName: string, params: unknown) => {
      rpcSpy(fnName, params);
      return Promise.resolve(rpcResults[fnName] ?? { data: [], error: null });
    },
  }),
}));

import { AttemptOwnershipError } from '@/src/domain/attempts';
import { SupabaseStudentSubjectAnalyticsRepository } from '@/src/infrastructure/supabase/studentSubjectAnalyticsRepository';

describe('Phase 3.3.2 SupabaseStudentSubjectAnalyticsRepository (TDD)', () => {
  it('requires actorUserId and rejects cross-student queries before touching DB', async () => {
    expect(() => new SupabaseStudentSubjectAnalyticsRepository('')).toThrow(
      /Authenticated actorUserId is required/i
    );

    const repo = new SupabaseStudentSubjectAnalyticsRepository('stu-1');
    await expect(
      repo.getSubjectAnalytics({
        studentUserId: 'stu-2',
        examSlug: null,
        targetClass: 6,
        fromDateIso: null,
        toDateIso: null,
        trendLimit: 20,
      })
    ).rejects.toThrow(AttemptOwnershipError);
  });

  it('invokes summary and trend RPCs in parallel with bounded params and hydrates DTOs', async () => {
    rpcSpy.mockClear();
    rpcResults.get_student_subject_analytics_summary = {
      data: [
        {
          total_completed_attempts_in_scope: 2,
          subject_id: 'subj-math',
          subject_slug: 'mathematics',
          subject_name: 'Mathematics',
          display_order: 1,
          completed_attempts_count: 2,
          total_questions: 6,
          answered_questions: 5,
          correct_count: 2,
          incorrect_count: 3,
          unanswered_count: 1,
          total_marks_available: 18,
          marks_obtained: 6,
          accuracy_percentage: 40,
          average_score_percentage: 33.33,
          latest_attempt_id: 'att-2',
          latest_paper_id: 'p-2',
          latest_paper_title: 'AISSEE Mock 2',
          latest_submitted_at: '2026-12-12T10:00:00.000Z',
          latest_evaluated_at: '2026-12-12T10:00:01.000Z',
          latest_marks_obtained: 3,
          latest_total_marks_available: 9,
          latest_score_percentage: 33.33,
          latest_accuracy_percentage: 50,
          best_attempt_id: 'att-1',
          best_paper_id: 'p-1',
          best_paper_title: 'AISSEE Mock 1',
          best_submitted_at: '2026-12-10T10:00:00.000Z',
          best_evaluated_at: '2026-12-10T10:00:01.000Z',
          best_marks_obtained: 3,
          best_total_marks_available: 9,
          best_score_percentage: 33.33,
          best_accuracy_percentage: 33.33,
        },
        {
          total_completed_attempts_in_scope: 2,
          subject_id: 'legacy:unattributed',
          subject_slug: 'legacy-unattributed',
          subject_name: 'Legacy / Unattributed Subject',
          display_order: 9999,
          completed_attempts_count: 3,
          total_questions: 10,
          answered_questions: 10,
          correct_count: 1,
          incorrect_count: 9,
          unanswered_count: 0,
          total_marks_available: 10,
          marks_obtained: 1,
          accuracy_percentage: 10,
          average_score_percentage: 10,
          latest_attempt_id: 'att-2',
          latest_paper_id: 'p-2',
          latest_paper_title: 'AISSEE Mock 2',
          latest_submitted_at: '2026-12-12T10:00:00.000Z',
          latest_evaluated_at: '2026-12-12T10:00:01.000Z',
          latest_marks_obtained: 1,
          latest_total_marks_available: 10,
          latest_score_percentage: 10,
          latest_accuracy_percentage: 10,
          best_attempt_id: 'att-2',
          best_paper_id: 'p-2',
          best_paper_title: 'AISSEE Mock 2',
          best_submitted_at: '2026-12-12T10:00:00.000Z',
          best_evaluated_at: '2026-12-12T10:00:01.000Z',
          best_marks_obtained: 1,
          best_total_marks_available: 10,
          best_score_percentage: 10,
          best_accuracy_percentage: 10,
        },
      ],
      error: null,
    };
    rpcResults.get_student_subject_trends = {
      data: [
        {
          attempt_id: 'att-1',
          paper_id: 'p-1',
          paper_title: 'AISSEE Mock 1',
          exam_slug: 'aissee',
          exam_name: 'AISSEE',
          target_class: 6,
          completed_at: '2026-12-10T10:00:00.000Z',
          subject_id: 'subj-math',
          subject_slug: 'mathematics',
          subject_name: 'Mathematics',
          display_order: 1,
          marks_obtained: 3,
          total_marks_available: 9,
          score_percentage: 33.33,
          accuracy_percentage: 33.33,
          question_count: 3,
          correct_count: 1,
          incorrect_count: 2,
          unanswered_count: 0,
        },
      ],
      error: null,
    };

    const repo = new SupabaseStudentSubjectAnalyticsRepository('stu-1');
    const result = await repo.getSubjectAnalytics({
      studentUserId: 'stu-1',
      examSlug: 'aissee',
      targetClass: 6,
      fromDateIso: '2026-12-01T00:00:00.000Z',
      toDateIso: '2026-12-31T23:59:59.999Z',
      trendLimit: 10,
    });

    expect(rpcSpy).toHaveBeenCalledWith('get_student_subject_analytics_summary', {
      p_student_user_id: 'stu-1',
      p_exam_slug: 'aissee',
      p_target_class: 6,
      p_from: '2026-12-01T00:00:00.000Z',
      p_to: '2026-12-31T23:59:59.999Z',
    });
    expect(rpcSpy).toHaveBeenCalledWith('get_student_subject_trends', {
      p_student_user_id: 'stu-1',
      p_exam_slug: 'aissee',
      p_target_class: 6,
      p_from: '2026-12-01T00:00:00.000Z',
      p_to: '2026-12-31T23:59:59.999Z',
      p_limit: 10,
    });
    expect(result.totalCompletedAttempts).toBe(2);
    expect(result.subjects[0]?.isWeak).toBe(true);
    expect(result.subjects[1]?.subjectId).toBe('legacy:unattributed');
    expect(result.subjects[1]?.isWeak).toBe(false);
    expect(result.subjects[1]?.weakSubjectStatus).toBe('insufficient_data');
    expect(result.weakSubjects).toHaveLength(1);
    expect(result.trend).toHaveLength(1);
  });
});
