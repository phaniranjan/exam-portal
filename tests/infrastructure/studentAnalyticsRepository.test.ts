import { describe, expect, it, vi } from 'vitest';
vi.mock('server-only', () => ({}));

const rpcSpy = vi.fn();

vi.mock('@/lib/supabaseServer', () => ({
  createPrivilegedServiceRoleClient: () => ({
    rpc: (...args: unknown[]) => {
      rpcSpy(...args);
      return {
        single: async () => rpcResult,
      };
    },
  }),
}));

let rpcResult: { data: Record<string, unknown> | null; error: { message: string } | null } = {
  data: null,
  error: null,
};

import { SupabaseStudentAnalyticsRepository } from '@/src/infrastructure/supabase/studentAnalyticsRepository';
import { AttemptOwnershipError } from '@/src/domain/attempts';

describe('Phase 3.3.1 SupabaseStudentAnalyticsRepository', () => {
  it('requires authenticated actorUserId and blocks cross-student queries before touching DB', async () => {
    expect(() => new SupabaseStudentAnalyticsRepository('')).toThrow(
      /Authenticated actorUserId is required/i
    );

    const repo = new SupabaseStudentAnalyticsRepository('stu-1');
    await expect(
      repo.getPerformanceSummary({
        studentUserId: 'stu-2',
        examSlug: null,
        targetClass: 6,
      })
    ).rejects.toThrow(AttemptOwnershipError);
  });

  it('invokes get_student_performance_summary RPC with scoped parameters and maps empty and populated rows cleanly', async () => {
    rpcSpy.mockClear();
    const repo = new SupabaseStudentAnalyticsRepository('stu-1');

    rpcResult = {
      data: {
        total_attempts: 0,
        completed_attempts: 0,
        average_score: 0,
        average_percentage: 0,
        best_score: 0,
        best_percentage: 0,
        latest_score: 0,
        latest_percentage: 0,
        accuracy: 0,
        completion_rate: 0,
        total_questions_evaluated: 0,
        total_correct: 0,
        total_incorrect: 0,
        total_unanswered: 0,
        latest_attempt_id: null,
        best_attempt_id: null,
      },
      error: null,
    };

    const emptySummary = await repo.getPerformanceSummary({
      studentUserId: 'stu-1',
      examSlug: null,
      targetClass: 6,
    });

    expect(rpcSpy).toHaveBeenCalledWith('get_student_performance_summary', {
      p_student_user_id: 'stu-1',
      p_exam_slug: null,
      p_target_class: 6,
    });
    expect(emptySummary.summary.totalAttempts).toBe(0);
    expect(emptySummary.latestAttempt).toBeNull();
    expect(emptySummary.bestAttempt).toBeNull();

    rpcResult = {
      data: {
        total_attempts: 4,
        completed_attempts: 3,
        average_score: 120.5,
        average_percentage: 60.25,
        best_score: 150,
        best_percentage: 75,
        latest_score: 140,
        latest_percentage: 70,
        accuracy: 81.25,
        completion_rate: 75,
        total_questions_evaluated: 40,
        total_correct: 26,
        total_incorrect: 6,
        total_unanswered: 8,
        latest_attempt_id: 'att-latest',
        latest_paper_id: 'paper-2',
        latest_paper_title: 'AISSEE Mock 2',
        latest_exam_slug: 'aissee',
        latest_exam_name: 'AISSEE',
        latest_target_class: 6,
        latest_total_score: 140,
        latest_max_score: 200,
        latest_accuracy: 78,
        latest_submitted_at: '2026-12-13T12:00:00.000Z',
        latest_evaluated_at: '2026-12-13T12:00:02.000Z',
        best_attempt_id: 'att-best',
        best_paper_id: 'paper-1',
        best_paper_title: 'AISSEE Mock 1',
        best_exam_slug: 'aissee',
        best_exam_name: 'AISSEE',
        best_target_class: 6,
        best_total_score: 150,
        best_max_score: 200,
        best_accuracy: 85,
        best_submitted_at: '2026-12-12T12:00:00.000Z',
        best_evaluated_at: '2026-12-12T12:00:02.000Z',
      },
      error: null,
    };

    const summary = await repo.getPerformanceSummary({
      studentUserId: 'stu-1',
      examSlug: 'aissee',
      targetClass: 6,
    });

    expect(summary.summary.averageScore).toBe(120.5);
    expect(summary.summary.completionRate).toBe(75);
    expect(summary.latestAttempt?.attemptId).toBe('att-latest');
    expect(summary.latestAttempt?.percentage).toBe(70);
    expect(summary.bestAttempt?.attemptId).toBe('att-best');
    expect(summary.bestAttempt?.percentage).toBe(75);
  });
});
