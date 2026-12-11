import { beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('server-only', () => ({}));

const mockDb = {
  attemptRow: {
    id: 'e1000000-0000-0000-0000-000000000001',
    user_id: '77777777-7777-7777-7777-777777777771',
    paper_id: 'b0000000-0000-0000-0000-000000000001',
    status: 'EVALUATED',
    submission_reason: 'USER_SUBMITTED',
    created_at: '2026-12-11T10:00:00.000Z',
    started_at: '2026-12-11T10:00:00.000Z',
    expires_at: '2026-12-11T10:25:00.000Z',
    submitted_at: '2026-12-11T10:10:00.000Z',
    evaluated_at: '2026-12-11T10:10:00.000Z',
    active_session_token: 'tok-1',
    submit_idempotency_key: 'idem-1',
    submit_request_hash: 'hash-1',
    responses: { 'd0000000-0000-0000-0000-000000000001': 'A' },
    palette_status: {},
    last_sync_version: 1,
    score: 3,
    max_score: 3,
    is_submitted: true,
    completed_at: '2026-12-11T10:10:00.000Z',
  } as Record<string, unknown>,
  evalRow: {
    id: 'ae000000-0000-0000-0000-000000000001',
    attempt_id: 'e1000000-0000-0000-0000-000000000001',
    total_score: 3,
    max_score: 3,
    percentage: 100,
    correct_count: 1,
    incorrect_count: 0,
    unanswered_count: 0,
    evaluated_at: '2026-12-11T10:10:00.000Z',
  } as Record<string, unknown>,
  evalItems: [
    {
      question_id: 'd0000000-0000-0000-0000-000000000001',
      answer_key_id: 'aa000000-0000-0000-0000-000000000001',
      answer_key_revision: 1,
      selected_option: 'A',
      is_correct: true,
      marks_awarded: 3,
    },
  ] as Array<Record<string, unknown>>,
  questions: [
    {
      id: 'd0000000-0000-0000-0000-000000000001',
      paper_id: 'b0000000-0000-0000-0000-000000000001',
      passage_id: null,
      section: 'Mathematics',
      question_number: 1,
      question_text: 'Question 1',
      diagram_url: null,
      options: { A: '1', B: '2', C: '3', D: '4' },
      marks: 3,
      negative_marks: 0,
      created_at: '2026-12-11T09:00:00.000Z',
    },
  ] as Array<Record<string, unknown>>,
  historicalKeys: [
    {
      id: 'aa000000-0000-0000-0000-000000000001',
      question_id: 'd0000000-0000-0000-0000-000000000001',
      revision_number: 1,
      correct_option: 'A',
      explanation: 'Historical rev 1 explanation',
    },
  ] as Array<Record<string, unknown>>,
  exactKeysError: null as { message: string } | null,
};

const rpcCalls: Array<{ fn: string; params: Record<string, unknown> }> = [];
const queriedTables: string[] = [];

function makeTableBuilder(table: string) {
  queriedTables.push(table);
  let isCurrentFilter = false;
  const builder: Record<string, unknown> = {
    select() {
      return builder;
    },
    eq(col: string, val: unknown) {
      if (col === 'is_current' && val === true) isCurrentFilter = true;
      return builder;
    },
    in() {
      return builder;
    },
    order() {
      return builder;
    },
    maybeSingle: async () => {
      if (table === 'user_attempts') return { data: mockDb.attemptRow, error: null };
      if (table === 'test_papers') return { data: { duration_minutes: 25 }, error: null };
      if (table === 'attempt_evaluations') return { data: mockDb.evalRow, error: null };
      return { data: null, error: null };
    },
    then(resolve: (value: { data: Array<Record<string, unknown>> | null; error: { message: string } | null }) => void) {
      if (table === 'attempt_evaluation_items') {
        resolve({ data: mockDb.evalItems, error: null });
      } else if (table === 'questions') {
        resolve({ data: mockDb.questions, error: null });
      } else if (table === 'question_answer_keys') {
        if (mockDb.exactKeysError) {
          resolve({ data: null, error: mockDb.exactKeysError });
          return;
        }
        // If current key is mistakenly requested, return rev 2 with Option D so substitution would be exposed
        if (isCurrentFilter) {
          resolve({
            data: [
              {
                id: 'aa000000-0000-0000-0000-000000000099',
                question_id: 'd0000000-0000-0000-0000-000000000001',
                revision_number: 2,
                correct_option: 'D',
                marks: 3,
                negative_marks: 0,
                explanation: 'WRONG CURRENT KEY SUBSTITUTION',
              },
            ],
            error: null,
          });
          return;
        }
        resolve({ data: mockDb.historicalKeys, error: null });
      } else {
        resolve({ data: [], error: null });
      }
    },
  };
  return builder;
}

vi.mock('@/lib/supabaseServer', () => ({
  createPrivilegedServiceRoleClient: () => ({
    from: (table: string) => makeTableBuilder(table),
    rpc: async (fn: string, params: Record<string, unknown>) => {
      rpcCalls.push({ fn, params });
      return {
        data: [
          {
            attempt_id: mockDb.attemptRow.id,
            paper_id: mockDb.attemptRow.paper_id,
            status: 'IN_PROGRESS',
            started_at: '2026-12-11T10:00:00.000Z',
            expires_at: '2026-12-11T10:25:00.000Z',
            duration_minutes: 25,
            active_session_token: 'tok-1',
            responses: {},
            palette_status: {},
            last_sync_version: 0,
            resumed: false,
            synced_at: '2026-12-11T10:01:00.000Z',
            outcome: 'EVALUATED',
            evaluation_id: mockDb.evalRow.id,
            submitted_at: '2026-12-11T10:10:00.000Z',
            evaluated_at: '2026-12-11T10:10:00.000Z',
            submission_reason: 'USER_SUBMITTED',
            score: 3,
            max_score: 3,
          },
        ],
        error: null,
      };
    },
  }),
}));

describe('Supabase attemptSubmissionRepository security & fail-closed review lookup', () => {
  beforeEach(() => {
    rpcCalls.length = 0;
    queriedTables.length = 0;
    mockDb.exactKeysError = null;
    mockDb.attemptRow = {
      ...mockDb.attemptRow,
      user_id: '77777777-7777-7777-7777-777777777771',
    };
    mockDb.questions = [
      {
        id: 'd0000000-0000-0000-0000-000000000001',
        paper_id: 'b0000000-0000-0000-0000-000000000001',
        passage_id: null,
        section: 'Mathematics',
        question_number: 1,
        question_text: 'Question 1',
        diagram_url: null,
        options: { A: '1', B: '2', C: '3', D: '4' },
        marks: 3,
        negative_marks: 0,
        created_at: '2026-12-11T09:00:00.000Z',
      },
    ];
    mockDb.historicalKeys = [
      {
        id: 'aa000000-0000-0000-0000-000000000001',
        question_id: 'd0000000-0000-0000-0000-000000000001',
        revision_number: 1,
        correct_option: 'A',
        explanation: 'Historical rev 1 explanation',
      },
    ];
  });

  it('returns the exact historical answer-key revision without substituting current keys', async () => {
    const { createSupabaseAttemptSubmissionRepository } = await import(
      '@/src/infrastructure/supabase/attemptSubmissionRepository'
    );
    const repo = createSupabaseAttemptSubmissionRepository(
      '77777777-7777-7777-7777-777777777771'
    );
    const review = await repo.getCurrentEvaluationReview(
      'e1000000-0000-0000-0000-000000000001'
    );

    expect(review).not.toBeNull();
    expect(review?.answerKey[0].correctOption).toBe('A');
    expect(review?.answerKey[0].explanation).toBe('Historical rev 1 explanation');
  });

  it('rejects cross-student evaluation review at the repository boundary before querying evaluation, item, question, or answer-key tables', async () => {
    const { AttemptOwnershipError } = await import('@/src/domain/attempts');
    const { createSupabaseAttemptSubmissionRepository } = await import(
      '@/src/infrastructure/supabase/attemptSubmissionRepository'
    );
    const studentARepo = createSupabaseAttemptSubmissionRepository(
      '77777777-7777-7777-7777-777777777779'
    );

    await expect(
      studentARepo.getCurrentEvaluationReview('e1000000-0000-0000-0000-000000000001')
    ).rejects.toThrow(AttemptOwnershipError);

    expect(queriedTables).not.toContain('attempt_evaluations');
    expect(queriedTables).not.toContain('attempt_evaluation_items');
    expect(queriedTables).not.toContain('questions');
    expect(queriedTables).not.toContain('question_answer_keys');
  });

  it('rejects unowned (user_id = null) attempt review lookup with AttemptOwnershipError', async () => {
    mockDb.attemptRow = { ...mockDb.attemptRow, user_id: null };
    const { AttemptOwnershipError } = await import('@/src/domain/attempts');
    const { createSupabaseAttemptSubmissionRepository } = await import(
      '@/src/infrastructure/supabase/attemptSubmissionRepository'
    );
    const repo = createSupabaseAttemptSubmissionRepository(
      '77777777-7777-7777-7777-777777777771'
    );

    await expect(
      repo.getCurrentEvaluationReview('e1000000-0000-0000-0000-000000000001')
    ).rejects.toThrow(AttemptOwnershipError);
    expect(queriedTables).not.toContain('attempt_evaluations');
  });

  it('requires a non-empty authenticated actorUserId when constructing the repository', async () => {
    const { createSupabaseAttemptSubmissionRepository } = await import(
      '@/src/infrastructure/supabase/attemptSubmissionRepository'
    );
    expect(() => createSupabaseAttemptSubmissionRepository('   ')).toThrow(
      /actorUserId/i
    );
  });

  it('fails closed when querying exact historical answer-key revisions returns a DB error', async () => {
    mockDb.exactKeysError = { message: 'historical key lookup failed' };
    const { createSupabaseAttemptSubmissionRepository } = await import(
      '@/src/infrastructure/supabase/attemptSubmissionRepository'
    );
    const repo = createSupabaseAttemptSubmissionRepository(
      '77777777-7777-7777-7777-777777777771'
    );

    await expect(
      repo.getCurrentEvaluationReview('e1000000-0000-0000-0000-000000000001')
    ).rejects.toThrow(/historical answer-key/i);
  });

  it('fails closed when a pinned historical answer-key revision is missing (never falls back to current key)', async () => {
    mockDb.historicalKeys = [];
    const { createSupabaseAttemptSubmissionRepository } = await import(
      '@/src/infrastructure/supabase/attemptSubmissionRepository'
    );
    const repo = createSupabaseAttemptSubmissionRepository(
      '77777777-7777-7777-7777-777777777771'
    );

    await expect(
      repo.getCurrentEvaluationReview('e1000000-0000-0000-0000-000000000001')
    ).rejects.toThrow(/historical answer-key revision/i);
  });

  it('fails closed when an evaluation item references a missing question', async () => {
    mockDb.questions = [];
    const { createSupabaseAttemptSubmissionRepository } = await import(
      '@/src/infrastructure/supabase/attemptSubmissionRepository'
    );
    const repo = createSupabaseAttemptSubmissionRepository(
      '77777777-7777-7777-7777-777777777771'
    );

    await expect(
      repo.getCurrentEvaluationReview('e1000000-0000-0000-0000-000000000001')
    ).rejects.toThrow(/missing question/i);
  });

  it('never passes caller timestamps (p_now, p_submitted_at, p_evaluated_at) to transactional SQL RPCs', async () => {
    const { createSupabaseAttemptSubmissionRepository } = await import(
      '@/src/infrastructure/supabase/attemptSubmissionRepository'
    );
    const repo = createSupabaseAttemptSubmissionRepository('user-1');

    await repo.startOrResumeAttemptTx({
      userId: 'user-1',
      paperId: 'b0000000-0000-0000-0000-000000000001',
      paperIdentifier: 'aissee',
      attemptId: 'e1000000-0000-0000-0000-000000000001',
      activeSessionToken: 'tok-1',
      durationMinutes: 25,
    });

    await repo.syncAttemptResponsesTx({
      attemptId: 'e1000000-0000-0000-0000-000000000001',
      actorUserId: 'user-1',
      sessionToken: 'tok-1',
      expectedSyncVersion: 0,
      responses: {},
      paletteStatus: {},
    });

    await repo.finalizeAttemptSubmissionAndEvaluationTx({
      attemptId: 'e1000000-0000-0000-0000-000000000001',
      actorUserId: 'user-1',
      sessionToken: 'tok-1',
      idempotencyKey: 'idem-1',
      requestHash: 'hash-1',
      submissionReason: 'USER_SUBMITTED',
      responses: {},
      paletteStatus: {},
      result: {
        totalQuestions: 0,
        totalScore: 0,
        rawScore: 0,
        maxScore: 0,
        percentage: 0,
        accuracy: 0,
        correctCount: 0,
        incorrectCount: 0,
        unansweredCount: 0,
        questionEvaluations: [],
        sectionSummaries: [],
      },
      evaluationItems: [],
    });

    expect(rpcCalls).toHaveLength(3);
    for (const call of rpcCalls) {
      expect('p_now' in call.params).toBe(false);
      expect('p_submitted_at' in call.params).toBe(false);
      expect('p_evaluated_at' in call.params).toBe(false);
    }
  });
});
