import { beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('server-only', () => ({}));

const STUDENT_A_ID = '77777777-7777-7777-7777-777777777771';
const STUDENT_B_ID = '77777777-7777-7777-7777-777777777772';
const ATTEMPT_A_ID = 'e1000000-0000-0000-0000-000000000001';
const ATTEMPT_B_ID = 'e1000000-0000-0000-0000-000000000002';
const PAPER_ID = 'b0000000-0000-0000-0000-000000000001';

const queriedTables: string[] = [];
let mockAttemptListRows: Array<Record<string, unknown>> = [];

const studentAAttemptRow = {
  id: ATTEMPT_A_ID,
  user_id: STUDENT_A_ID,
  paper_id: PAPER_ID,
  status: 'EVALUATED',
  submission_reason: 'USER_SUBMITTED',
  created_at: '2026-12-11T10:00:00.000Z',
  started_at: '2026-12-11T10:00:00.000Z',
  expires_at: '2026-12-11T10:25:00.000Z',
  submitted_at: '2026-12-11T10:10:00.000Z',
  evaluated_at: '2026-12-11T10:10:00.000Z',
  active_session_token: 'tok-a',
  submit_idempotency_key: 'idem-a',
  submit_request_hash: 'hash-a',
  responses: { 'd0000000-0000-0000-0000-000000000001': 'A' },
  palette_status: {},
  last_sync_version: 1,
  score: 3,
  max_score: 3,
  is_submitted: true,
  completed_at: '2026-12-11T10:10:00.000Z',
};

const studentBAttemptRow = {
  id: ATTEMPT_B_ID,
  user_id: STUDENT_B_ID,
  paper_id: PAPER_ID,
  status: 'EVALUATED',
  submission_reason: 'USER_SUBMITTED',
  created_at: '2026-12-11T10:00:00.000Z',
  started_at: '2026-12-11T10:00:00.000Z',
  expires_at: '2026-12-11T10:25:00.000Z',
  submitted_at: '2026-12-11T10:12:00.000Z',
  evaluated_at: '2026-12-11T10:12:00.000Z',
  active_session_token: 'tok-b',
  submit_idempotency_key: 'idem-b',
  submit_request_hash: 'hash-b',
  responses: { 'd0000000-0000-0000-0000-000000000001': 'A' },
  palette_status: {},
  last_sync_version: 1,
  score: 3,
  max_score: 3,
  is_submitted: true,
  completed_at: '2026-12-11T10:12:00.000Z',
};

function makeTableBuilder(table: string) {
  queriedTables.push(table);
  const filters: Record<string, unknown> = {};
  const builder: Record<string, unknown> = {
    select() {
      return builder;
    },
    eq(col: string, val: unknown) {
      filters[col] = val;
      return builder;
    },
    in() {
      return builder;
    },
    order() {
      return builder;
    },
    maybeSingle: async () => {
      if (table === 'user_attempts') {
        const row = filters.id === ATTEMPT_A_ID ? studentAAttemptRow : studentBAttemptRow;
        return { data: row, error: null };
      }
      if (table === 'test_papers') return { data: { duration_minutes: 25 }, error: null };
      if (table === 'attempt_evaluations') {
        return {
          data: {
            id: 'ae000000-0000-0000-0000-000000000001',
            attempt_id: ATTEMPT_A_ID,
            total_score: 3,
            max_score: 3,
            percentage: 100,
            correct_count: 1,
            incorrect_count: 0,
            unanswered_count: 0,
            evaluated_at: '2026-12-11T10:10:00.000Z',
          },
          error: null,
        };
      }
      return { data: null, error: null };
    },
    then(resolve: (value: { data: unknown[]; error: null }) => void) {
      if (table === 'attempt_evaluation_items') {
        resolve({
          data: [
            {
              question_id: 'd0000000-0000-0000-0000-000000000001',
              answer_key_id: 'aa000000-0000-0000-0000-000000000001',
              answer_key_revision: 1,
              selected_option: 'A',
              is_correct: true,
              marks_awarded: 3,
            },
          ],
          error: null,
        });
        return;
      }
      if (table === 'questions') {
        resolve({
          data: [
            {
              id: 'd0000000-0000-0000-0000-000000000001',
              paper_id: PAPER_ID,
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
          ],
          error: null,
        });
        return;
      }
      if (table === 'question_answer_keys') {
        resolve({
          data: [
            {
              id: 'aa000000-0000-0000-0000-000000000001',
              question_id: 'd0000000-0000-0000-0000-000000000001',
              revision_number: 1,
              correct_option: 'A',
              explanation: 'Pinned rev 1 explanation',
            },
          ],
          error: null,
        });
        return;
      }
      if (table === 'user_attempts') {
        resolve({ data: mockAttemptListRows, error: null });
        return;
      }
      if (table === 'attempt_evaluations') {
        resolve({
          data: [
            {
              id: 'ae000000-0000-0000-0000-000000000001',
              attempt_id: ATTEMPT_A_ID,
              evaluation_revision: 1,
              evaluation_reason: 'INITIAL_SUBMISSION',
              scoring_algorithm_version: 'assessment-v1',
              total_score: 3,
              raw_score: 3,
              max_score: 3,
              percentage: 100,
              accuracy: 100,
              correct_count: 1,
              incorrect_count: 0,
              unanswered_count: 0,
              section_breakdown: [],
              evaluated_at: '2026-12-11T10:10:00.000Z',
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
              id: PAPER_ID,
              exam_id: 'a0000000-0000-0000-0000-000000000001',
              title: 'AISSEE Paper',
              year: 2024,
              target_class: 6,
              duration_minutes: 25,
              total_marks: 3,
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
    rpc: vi.fn(),
  }),
}));

describe('SupabaseStudentResultsRepository repository-level ownership enforcement', () => {
  beforeEach(() => {
    queriedTables.length = 0;
    mockAttemptListRows = [studentAAttemptRow];
  });

  it('rejects getCurrentEvaluationReviewForUser when Student A repository tries to read Student B attempt or passes mismatched actorUserId', async () => {
    const { AttemptOwnershipError } = await import('@/src/domain/attempts');
    const { SupabaseStudentResultsRepository } = await import(
      '@/src/infrastructure/supabase/studentResultsRepository'
    );

    const repoForStudentA = new SupabaseStudentResultsRepository(STUDENT_A_ID);

    await expect(
      repoForStudentA.getCurrentEvaluationReviewForUser(ATTEMPT_B_ID, STUDENT_A_ID)
    ).rejects.toThrow(AttemptOwnershipError);

    await expect(
      repoForStudentA.getCurrentEvaluationReviewForUser(ATTEMPT_B_ID, STUDENT_B_ID)
    ).rejects.toThrow(AttemptOwnershipError);

    expect(queriedTables).not.toContain('attempt_evaluations');
    expect(queriedTables).not.toContain('attempt_evaluation_items');
    expect(queriedTables).not.toContain('questions');
    expect(queriedTables).not.toContain('question_answer_keys');
  });

  it('rejects findAttemptResultRecord, listEvaluatedAttemptsForStudent, and listEvaluatedAttemptsForStudentPaper for cross-student queries', async () => {
    const { AttemptOwnershipError } = await import('@/src/domain/attempts');
    const { SupabaseStudentResultsRepository } = await import(
      '@/src/infrastructure/supabase/studentResultsRepository'
    );

    const repoForStudentA = new SupabaseStudentResultsRepository(STUDENT_A_ID);

    await expect(repoForStudentA.findAttemptResultRecord(ATTEMPT_B_ID)).rejects.toThrow(
      AttemptOwnershipError
    );
    expect(queriedTables).not.toContain('attempt_evaluations');
    expect(queriedTables).not.toContain('test_papers');

    await expect(repoForStudentA.listEvaluatedAttemptsForStudent(STUDENT_B_ID)).rejects.toThrow(
      AttemptOwnershipError
    );
    await expect(
      repoForStudentA.listEvaluatedAttemptsForStudentPaper(STUDENT_B_ID, PAPER_ID)
    ).rejects.toThrow(AttemptOwnershipError);
  });

  it('allows the owning student to load their verified evaluation review with exact historical key matching', async () => {
    const { SupabaseStudentResultsRepository } = await import(
      '@/src/infrastructure/supabase/studentResultsRepository'
    );

    const repoForStudentA = new SupabaseStudentResultsRepository(STUDENT_A_ID);
    const review = await repoForStudentA.getCurrentEvaluationReviewForUser(
      ATTEMPT_A_ID,
      STUDENT_A_ID
    );

    expect(review).not.toBeNull();
    expect(review?.attemptId).toBe(ATTEMPT_A_ID);
    expect(review?.answerKey[0]?.correctOption).toBe('A');
    expect(review?.answerKey[0]?.explanation).toBe('Pinned rev 1 explanation');
  });

  it('rejects foreign or unowned attempt rows returned by list queries before hydrating evaluations or papers', async () => {
    const { AttemptOwnershipError } = await import('@/src/domain/attempts');
    const { SupabaseStudentResultsRepository } = await import(
      '@/src/infrastructure/supabase/studentResultsRepository'
    );

    const repoForStudentA = new SupabaseStudentResultsRepository(STUDENT_A_ID);

    mockAttemptListRows = [studentAAttemptRow, studentBAttemptRow];
    await expect(repoForStudentA.listEvaluatedAttemptsForStudent(STUDENT_A_ID)).rejects.toThrow(
      AttemptOwnershipError
    );
    expect(queriedTables).not.toContain('attempt_evaluations');
    expect(queriedTables).not.toContain('test_papers');

    queriedTables.length = 0;
    mockAttemptListRows = [{ ...studentAAttemptRow, user_id: null }];
    await expect(
      repoForStudentA.listEvaluatedAttemptsForStudentPaper(STUDENT_A_ID, PAPER_ID)
    ).rejects.toThrow(AttemptOwnershipError);
    expect(queriedTables).not.toContain('attempt_evaluations');
    expect(queriedTables).not.toContain('test_papers');

    queriedTables.length = 0;
    mockAttemptListRows = [studentAAttemptRow];
    const ownedHistory = await repoForStudentA.listEvaluatedAttemptsForStudent(STUDENT_A_ID);
    expect(ownedHistory).toHaveLength(1);
    expect(ownedHistory[0]?.attemptId).toBe(ATTEMPT_A_ID);
    expect(ownedHistory[0]?.totalScore).toBe(3);
  });
});
