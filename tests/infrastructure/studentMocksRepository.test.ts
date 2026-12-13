import { beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('server-only', () => ({}));

const rpcCalls: string[] = [];
const selectCalls: Array<{ table: string; columns: string }> = [];
const eqCalls: Array<{ table: string; column: string; value: unknown }> = [];

let mockRpcRows: Array<Record<string, unknown>> = [];
let mockAttemptRows: Array<Record<string, unknown>> = [];
let mockEvalRows: Array<Record<string, unknown>> = [];

vi.mock('@/lib/supabaseServer', () => ({
  createPublicServerSupabaseClient: () => ({
    rpc: async (fnName: string) => {
      rpcCalls.push(fnName);
      return { data: mockRpcRows, error: null };
    },
  }),
  createPrivilegedServiceRoleClient: () => ({
    from: (table: string) => {
      const builder = {
        select(columns: string) {
          selectCalls.push({ table, columns });
          return builder;
        },
        eq(column: string, value: unknown) {
          eqCalls.push({ table, column, value });
          return builder;
        },
        in() {
          return builder;
        },
        order() {
          return Promise.resolve({
            data: table === 'user_attempts' ? mockAttemptRows : mockEvalRows,
            error: null,
          });
        },
      };
      return builder;
    },
  }),
}));

describe('Phase 3.2.1 SupabaseStudentMocksRepository (TDD)', () => {
  beforeEach(() => {
    rpcCalls.length = 0;
    selectCalls.length = 0;
    eqCalls.length = 0;
    mockRpcRows = [
      {
        id: 'mock-1',
        exam_id: 'exam-aissee',
        exam_slug: 'aissee',
        exam_name: 'AISSEE',
        title: 'AISSEE Mock 1',
        year: 2026,
        target_class: 6,
        duration_minutes: 150,
        total_marks: 300,
        sections: ['Mathematics'],
        language_code: 'en',
        shuffle_questions: true,
        shuffle_options: true,
        negative_marking_enabled: false,
        is_published: true,
        published_at: '2026-12-12T10:00:00.000Z',
        question_count: 50,
      },
    ];
    mockAttemptRows = [
      {
        id: 'att-1',
        user_id: 'stu-1',
        paper_id: 'mock-1',
        status: 'EVALUATED',
        started_at: '2026-12-12T11:00:00.000Z',
        expires_at: '2026-12-12T13:30:00.000Z',
        submitted_at: '2026-12-12T12:45:00.000Z',
        evaluated_at: '2026-12-12T12:45:01.000Z',
        responses: { q1: 'A' },
        last_sync_version: 2,
      },
    ];
    mockEvalRows = [
      {
        id: 'eval-1',
        attempt_id: 'att-1',
        total_score: 280,
        max_score: 300,
        percentage: 93.33,
        accuracy: 95,
        evaluated_at: '2026-12-12T12:45:01.000Z',
      },
    ];
  });

  it('uses public list_published_mock_summaries RPC and owner-scoped allowlisted queries for progress', async () => {
    const { SupabaseStudentMocksRepository } = await import(
      '@/src/infrastructure/supabase/studentMocksRepository'
    );
    const repo = new SupabaseStudentMocksRepository();

    const mocks = await repo.listPublishedGeneratedMocks();
    expect(rpcCalls).toEqual(['list_published_mock_summaries']);
    expect(mocks).toHaveLength(1);
    expect(mocks[0]?.paperOrigin).toBe('GENERATED_MOCK');
    expect(mocks[0]?.isStudentVisible).toBe(true);

    const attempts = await repo.listStudentAttemptsForPapers('stu-1', ['mock-1']);
    expect(attempts).toHaveLength(1);
    expect(eqCalls).toContainEqual({ table: 'user_attempts', column: 'user_id', value: 'stu-1' });
    for (const call of selectCalls) {
      expect(call.columns).not.toContain('*');
      expect(call.columns).not.toContain('active_session_token');
    }

    const evals = await repo.listCurrentEvaluationsForAttempts(['att-1']);
    expect(evals).toHaveLength(1);
    expect(eqCalls).toContainEqual({
      table: 'attempt_evaluations',
      column: 'is_current',
      value: true,
    });
  });

  it('rejects unauthenticated empty studentUserId or mismatched row ownership defensively', async () => {
    const { AttemptOwnershipError } = await import('@/src/domain/attempts');
    const { SupabaseStudentMocksRepository } = await import(
      '@/src/infrastructure/supabase/studentMocksRepository'
    );
    const repo = new SupabaseStudentMocksRepository();

    await expect(repo.listStudentAttemptsForPapers('  ', ['mock-1'])).rejects.toThrow();

    mockAttemptRows = [
      {
        ...mockAttemptRows[0]!,
        user_id: 'stu-other',
      },
    ];
    await expect(repo.listStudentAttemptsForPapers('stu-1', ['mock-1'])).rejects.toBeInstanceOf(
      AttemptOwnershipError
    );
  });
});
