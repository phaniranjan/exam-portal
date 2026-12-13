import { describe, expect, it, vi } from 'vitest';
vi.mock('server-only', () => ({}));

const rpcSpy = vi.fn();
const examMaybeSingleSpy = vi.fn();

vi.mock('@/lib/supabaseServer', () => ({
  createPrivilegedServiceRoleClient: () => ({
    from: (table: string) => {
      if (table === 'exams') {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: () => examMaybeSingleSpy(),
            }),
          }),
        };
      }
      throw new Error(`Unexpected direct table query in learning plan repo: ${table}`);
    },
    rpc: (fnName: string, params: unknown) => {
      rpcSpy(fnName, params);
      if (fnName === 'get_student_learning_plan_subject_context') {
        return Promise.resolve({
          data: [
            {
              subject_id: 'subj-math',
              subject_slug: 'mathematics',
              subject_name: 'Mathematics',
              display_order: 1,
              eligible_published_questions_count: 42,
              fresh_questions_count: 35,
            },
          ],
          error: null,
        });
      }
      if (fnName === 'list_learning_plan_paper_actions') {
        return Promise.resolve({
          data: [
            {
              subject_id: 'subj-math',
              paper_id: 'mock-1',
              paper_title: 'AISSEE Class 6 Mock 1',
              paper_origin: 'GENERATED_MOCK',
              subject_question_count: 25,
              total_question_count: 125,
              duration_minutes: 150,
            },
          ],
          error: null,
        });
      }
      return Promise.resolve({ data: [], error: null });
    },
  }),
}));

import { AttemptOwnershipError } from '@/src/domain/attempts';
import { SupabaseStudentLearningPlanRepository } from '@/src/infrastructure/supabase/studentLearningPlanRepository';

describe('Phase 3.3.3.1 SupabaseStudentLearningPlanRepository (TDD)', () => {
  it('requires actorUserId and rejects cross-student queries before touching DB', async () => {
    expect(() => new SupabaseStudentLearningPlanRepository('')).toThrow(
      /Authenticated actorUserId is required/i
    );

    const repo = new SupabaseStudentLearningPlanRepository('stu-1');
    await expect(
      repo.listActiveCurriculumSubjectAvailability({
        studentUserId: 'stu-2',
        examSlug: 'aissee',
        targetClass: 6,
      })
    ).rejects.toThrow(AttemptOwnershipError);
  });

  it('calls aggregate DB RPCs once without N+1 queries and maps public-safe DTO records', async () => {
    rpcSpy.mockClear();
    examMaybeSingleSpy.mockResolvedValue({
      data: {
        id: 'exam-aissee',
        slug: 'aissee',
        name: 'AISSEE',
        target_classes: [6, 9],
      },
      error: null,
    });

    const repo = new SupabaseStudentLearningPlanRepository('stu-1');
    const exam = await repo.getExamBySlug('AISSEE');
    expect(exam).toEqual({
      id: 'exam-aissee',
      slug: 'aissee',
      name: 'AISSEE',
      targetClasses: [6, 9],
    });

    const subjects = await repo.listActiveCurriculumSubjectAvailability({
      studentUserId: 'stu-1',
      examSlug: 'aissee',
      targetClass: 6,
    });
    expect(subjects).toEqual([
      {
        subjectId: 'subj-math',
        subjectSlug: 'mathematics',
        subjectName: 'Mathematics',
        displayOrder: 1,
        eligiblePublishedQuestionsCount: 42,
        freshQuestionsCount: 35,
      },
    ]);

    const actions = await repo.listPublishedPaperActions({
      examSlug: 'aissee',
      targetClass: 6,
    });
    expect(actions).toEqual([
      {
        subjectId: 'subj-math',
        paperId: 'mock-1',
        paperTitle: 'AISSEE Class 6 Mock 1',
        paperOrigin: 'GENERATED_MOCK',
        subjectQuestionCount: 25,
        totalQuestionCount: 125,
        durationMinutes: 150,
      },
    ]);

    expect(rpcSpy).toHaveBeenCalledTimes(2);
    expect(rpcSpy).toHaveBeenCalledWith('get_student_learning_plan_subject_context', {
      p_student_user_id: 'stu-1',
      p_exam_slug: 'aissee',
      p_target_class: 6,
    });
    expect(rpcSpy).toHaveBeenCalledWith('list_learning_plan_paper_actions', {
      p_exam_slug: 'aissee',
      p_target_class: 6,
    });
  });
});
