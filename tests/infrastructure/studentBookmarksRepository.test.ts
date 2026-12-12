import { beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('server-only', () => ({}));

const STUDENT_A_ID = '77777777-7777-7777-7777-777777777771';
const STUDENT_B_ID = '77777777-7777-7777-7777-777777777772';
const QUESTION_1_ID = 'd0000000-0000-0000-0000-000000000001';
const PAPER_1_ID = 'b0000000-0000-0000-0000-000000000001';

const queriedTables: string[] = [];
const mutatedTables: Array<{ table: string; op: string }> = [];
const upsertCalls: Array<{
  table: string;
  values: Record<string, unknown>;
  options?: { onConflict?: string; ignoreDuplicates?: boolean };
}> = [];
let mockBookmarkRows: Array<Record<string, unknown>> = [];
let dbBookmarkStore: Array<Record<string, unknown>> = [];

function makeTableBuilder(table: string) {
  queriedTables.push(table);
  let pendingUpsert: {
    values: Record<string, unknown>;
    options?: { onConflict?: string; ignoreDuplicates?: boolean };
  } | null = null;
  const eqFilters: Record<string, unknown> = {};
  const builder: Record<string, unknown> = {
    select() {
      return builder;
    },
    insert() {
      mutatedTables.push({ table, op: 'insert' });
      return builder;
    },
    upsert(
      values: Record<string, unknown>,
      options?: { onConflict?: string; ignoreDuplicates?: boolean }
    ) {
      mutatedTables.push({ table, op: 'upsert' });
      upsertCalls.push({ table, values, options });
      pendingUpsert = { values, options };
      return builder;
    },
    delete() {
      mutatedTables.push({ table, op: 'delete' });
      return builder;
    },
    eq(col: string, val: unknown) {
      eqFilters[col] = val;
      return builder;
    },
    in() {
      return builder;
    },
    order() {
      return builder;
    },
    maybeSingle: async () => {
      if (table === 'questions') {
        return {
          data: { id: QUESTION_1_ID, paper_id: PAPER_1_ID },
          error: null,
        };
      }
      if (table === 'test_papers') {
        return {
          data: { id: PAPER_1_ID, is_published: true },
          error: null,
        };
      }
      if (table === 'bookmarked_questions') {
        if (pendingUpsert) {
          const userId = String(pendingUpsert.values.user_id);
          const questionId = String(pendingUpsert.values.question_id);
          const existing = dbBookmarkStore.find(
            (r) => String(r.user_id) === userId && String(r.question_id) === questionId
          );
          if (existing) {
            if (!pendingUpsert.options?.ignoreDuplicates) {
              // Mirrors PostgreSQL ON CONFLICT DO UPDATE hitting BEFORE UPDATE immutability trigger.
              return {
                data: null,
                error: {
                  code: '22023',
                  message:
                    'bookmarked_questions rows are immutable; delete and insert instead of updating',
                },
              };
            }
            // Mirrors PostgreSQL ON CONFLICT DO NOTHING returning zero inserted rows.
            return { data: null, error: null };
          }
          const created = {
            id: `bm-${dbBookmarkStore.length + 1}`,
            user_id: userId,
            question_id: questionId,
            created_at: '2026-12-11T10:00:00.000Z',
          };
          dbBookmarkStore.push(created);
          return { data: created, error: null };
        }

        const matched =
          dbBookmarkStore.find(
            (r) =>
              (!eqFilters.user_id || String(r.user_id) === String(eqFilters.user_id)) &&
              (!eqFilters.question_id || String(r.question_id) === String(eqFilters.question_id))
          ) ?? null;
        return { data: matched, error: null };
      }
      return { data: null, error: null };
    },
    then(resolve: (value: { data: unknown[]; error: null }) => void) {
      if (table === 'bookmarked_questions') {
        resolve({ data: mockBookmarkRows, error: null });
        return;
      }
      if (table === 'questions') {
        resolve({
          data: [
            {
              id: QUESTION_1_ID,
              paper_id: PAPER_1_ID,
              passage_id: null,
              section: 'Mathematics',
              question_number: 1,
              question_text: 'What is $3/4 + 1/8$?',
              diagram_url: null,
              options: { A: '1', B: '2', C: '3', D: '4' },
              marks: 3,
              negative_marks: 0,
              created_at: '2026-12-11T09:00:00.000Z',
            },
          ],
          error: null,
        });
        return;
      }
      if (table === 'test_papers') {
        resolve({
          data: [
            {
              id: PAPER_1_ID,
              exam_id: 'a0000000-0000-0000-0000-000000000001',
              title: 'AISSEE Paper',
              year: 2024,
              target_class: 6,
              duration_minutes: 25,
              total_marks: 13,
              sections: ['Mathematics'],
              is_published: true,
            },
          ],
          error: null,
        });
        return;
      }
      if (table === 'exams') {
        resolve({
          data: [
            {
              id: 'a0000000-0000-0000-0000-000000000001',
              slug: 'aissee',
              name: 'AISSEE',
              target_classes: [6, 9],
            },
          ],
          error: null,
        });
        return;
      }
      resolve({ data: [], error: null });
    },
  };
  return builder;
}

vi.mock('@/lib/supabaseServer', () => ({
  createPrivilegedServiceRoleClient: () => ({
    from: (table: string) => makeTableBuilder(table),
  }),
}));

describe('SupabaseStudentBookmarksRepository ownership & boundary enforcement (TDD)', () => {
  beforeEach(() => {
    queriedTables.length = 0;
    mutatedTables.length = 0;
    upsertCalls.length = 0;
    dbBookmarkStore = [];
    mockBookmarkRows = [
      {
        id: 'bm-1',
        user_id: STUDENT_A_ID,
        question_id: QUESTION_1_ID,
        created_at: '2026-12-11T12:00:00.000Z',
      },
    ];
  });

  it('rejects empty actorUserId and cross-student repository calls with AttemptOwnershipError', async () => {
    const { AttemptOwnershipError } = await import('@/src/domain/attempts');
    const { SupabaseStudentBookmarksRepository } = await import(
      '@/src/infrastructure/supabase/studentBookmarksRepository'
    );

    expect(() => new SupabaseStudentBookmarksRepository('   ')).toThrow(/actorUserId/i);

    const repoA = new SupabaseStudentBookmarksRepository(STUDENT_A_ID);
    await expect(repoA.listBookmarksForStudent(STUDENT_B_ID)).rejects.toThrow(
      AttemptOwnershipError
    );
    await expect(repoA.listBookmarkedQuestionIdsForPaper(STUDENT_B_ID, PAPER_1_ID)).rejects.toThrow(
      AttemptOwnershipError
    );
    await expect(repoA.upsertBookmark(STUDENT_B_ID, QUESTION_1_ID)).rejects.toThrow(
      AttemptOwnershipError
    );
    await expect(repoA.deleteBookmark(STUDENT_B_ID, QUESTION_1_ID)).rejects.toThrow(
      AttemptOwnershipError
    );
    await expect(
      repoA.findBookmarkForStudentQuestion(STUDENT_B_ID, QUESTION_1_ID)
    ).rejects.toThrow(AttemptOwnershipError);
  });

  it('rejects foreign or unowned returned bookmark rows before hydrating public questions and never writes to exam/attempt tables', async () => {
    const { AttemptOwnershipError } = await import('@/src/domain/attempts');
    const { SupabaseStudentBookmarksRepository } = await import(
      '@/src/infrastructure/supabase/studentBookmarksRepository'
    );

    const repoA = new SupabaseStudentBookmarksRepository(STUDENT_A_ID);

    mockBookmarkRows = [
      {
        id: 'bm-foreign',
        user_id: STUDENT_B_ID,
        question_id: QUESTION_1_ID,
        created_at: '2026-12-11T12:00:00.000Z',
      },
    ];

    await expect(repoA.listBookmarksForStudent(STUDENT_A_ID)).rejects.toThrow(
      AttemptOwnershipError
    );
    expect(queriedTables).not.toContain('questions');

    mockBookmarkRows = [
      {
        id: 'bm-1',
        user_id: STUDENT_A_ID,
        question_id: QUESTION_1_ID,
        created_at: '2026-12-11T12:00:00.000Z',
      },
    ];

    await repoA.upsertBookmark(STUDENT_A_ID, QUESTION_1_ID);
    await repoA.deleteBookmark(STUDENT_A_ID, QUESTION_1_ID);

    expect(mutatedTables.every((m) => m.table === 'bookmarked_questions')).toBe(true);
    expect(queriedTables).not.toContain('question_answer_keys');
    expect(queriedTables).not.toContain('user_attempts');
    expect(queriedTables).not.toContain('attempt_evaluations');
  });

  it('uses ON CONFLICT DO NOTHING (ignoreDuplicates: true) and returns the original existing bookmark on duplicate saves without triggering UPDATE', async () => {
    const { SupabaseStudentBookmarksRepository } = await import(
      '@/src/infrastructure/supabase/studentBookmarksRepository'
    );

    const repoA = new SupabaseStudentBookmarksRepository(STUDENT_A_ID);

    const first = await repoA.upsertBookmark(STUDENT_A_ID, QUESTION_1_ID);
    const second = await repoA.upsertBookmark(STUDENT_A_ID, QUESTION_1_ID);

    expect(first.bookmarked).toBe(true);
    expect(first.bookmarkId).toBe('bm-1');
    expect(first.bookmarkedAt).toBe('2026-12-11T10:00:00.000Z');

    expect(second).toEqual(first);
    expect(dbBookmarkStore).toHaveLength(1);
    expect(upsertCalls).toHaveLength(2);
    for (const call of upsertCalls) {
      expect(call.options).toEqual({
        onConflict: 'user_id,question_id',
        ignoreDuplicates: true,
      });
    }
  });
});
