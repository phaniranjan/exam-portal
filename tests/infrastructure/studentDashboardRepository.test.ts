import { describe, expect, it, vi } from 'vitest';
vi.mock('server-only', () => ({}));

const mockRpc = vi.fn();
const mockFrom = vi.fn();

vi.mock('@/lib/supabaseServer', () => ({
  createPublicServerSupabaseClient: () => ({
    rpc: mockRpc,
    from: mockFrom,
  }),
  createPrivilegedServiceRoleClient: vi.fn(),
}));

describe('SupabaseStudentDashboardRepository database-side aggregation (P2.2)', () => {
  it('uses list_published_paper_summaries RPC instead of loading question rows into application memory', async () => {
    mockRpc.mockResolvedValueOnce({
      data: [
        {
          id: 'paper-1',
          exam_id: 'exam-1',
          exam_slug: 'aissee',
          exam_name: 'AISSEE',
          title: 'AISSEE 2024 Model Paper',
          year: 2024,
          target_class: 6,
          duration_minutes: 25,
          total_marks: 12,
          sections: ['Mathematics', 'Intelligence'],
          is_published: true,
          question_count: 5,
        },
      ],
      error: null,
    });

    const { SupabaseStudentDashboardRepository } = await import(
      '@/src/infrastructure/supabase/studentDashboardRepository'
    );
    const repo = new SupabaseStudentDashboardRepository();
    const papers = await repo.listPublishedPapersWithExams();

    expect(mockRpc).toHaveBeenCalledWith('list_published_paper_summaries');
    expect(mockFrom).not.toHaveBeenCalled();
    expect(papers).toEqual([
      {
        id: 'paper-1',
        examId: 'exam-1',
        examSlug: 'aissee',
        examName: 'AISSEE',
        title: 'AISSEE 2024 Model Paper',
        year: 2024,
        targetClass: 6,
        durationMinutes: 25,
        totalMarks: 12,
        sections: ['Mathematics', 'Intelligence'],
        isPublished: true,
        questionCount: 5,
      },
    ]);
  });
});
