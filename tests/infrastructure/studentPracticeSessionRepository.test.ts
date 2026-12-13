import { beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('server-only', () => ({}));

const rpcSpy = vi.fn();
const fromTablesCalled: string[] = [];

const STUDENT_ID = '11111111-1111-4111-8111-111111111111';
const SESSION_ID = '22222222-2222-4222-8222-222222222222';
const SUBJECT_ID = '33333333-3333-4333-8333-333333333333';
const QUESTION_ID = '44444444-4444-4444-8444-444444444444';
const VERSION_ID = '55555555-5555-4555-8555-555555555555';

const mockSupabaseClient = {
  rpc: (...args: unknown[]) => rpcSpy(...args),
  from: (table: string) => {
    fromTablesCalled.push(table);
    return {
      select: () => {
        if (table === 'student_practice_session_items') {
          return {
            eq: () => ({
              order: async () => ({
                data: [
                  {
                    question_id: QUESTION_ID,
                    question_version_id: VERSION_ID,
                    position: 1,
                    selected_option: null,
                    answer_key_id: null,
                    answer_key_revision: null,
                    status: null,
                    is_correct: null,
                    marks_awarded: 0,
                    max_marks: 3,
                  },
                ],
                error: null,
              }),
            }),
          };
        }
        if (table === 'question_versions') {
          return {
            in: async () => ({
              data: [
                {
                  id: VERSION_ID,
                  question_id: QUESTION_ID,
                  section_name: 'Mathematics',
                  question_text: 'What is 6 x 7?',
                  options: { A: '40', B: '42', C: '44', D: '48' },
                  diagram_url: null,
                },
              ],
              error: null,
            }),
          };
        }
        return {
          eq: () => ({
            maybeSingle: async () => ({ data: null, error: null }),
          }),
        };
      },
    };
  },
};

vi.mock('@/lib/supabaseServer', () => ({
  createPrivilegedServiceRoleClient: () => mockSupabaseClient,
}));

import {
  PracticeSessionConflictError,
  PracticeSessionExpiredError,
} from '@/src/application/services/studentPracticeSessionService';
import { AttemptOwnershipError } from '@/src/domain/attempts';
import { SupabaseStudentPracticeSessionRepository } from '@/src/infrastructure/supabase/studentPracticeSessionRepository';

describe('SupabaseStudentPracticeSessionRepository', () => {
  beforeEach(() => {
    rpcSpy.mockReset();
    fromTablesCalled.length = 0;
  });

  it('loads pinned public questions without querying question_answer_keys', async () => {
    const repo = new SupabaseStudentPracticeSessionRepository(STUDENT_ID);
    const questions = await repo.loadPinnedPublicQuestions(SESSION_ID);

    expect(questions).toHaveLength(1);
    expect(questions[0]!.questionId).toBe(QUESTION_ID);
    expect(questions[0]!.marks).toBe(3);
    expect(fromTablesCalled).toEqual(['student_practice_session_items', 'question_versions']);
    expect(fromTablesCalled).not.toContain('question_answer_keys');
    expect(JSON.stringify(questions)).not.toContain('correctOption');
    expect(JSON.stringify(questions)).not.toContain('explanation');
  });

  it('rejects mismatched actor ownership and maps PostgreSQL P0422/P0409 SQLSTATEs cleanly', async () => {
    const repo = new SupabaseStudentPracticeSessionRepository(STUDENT_ID);

    await expect(
      repo.startOrResumeSessionTx({
        studentUserId: '99999999-9999-4999-8999-999999999999',
        examSlug: 'aissee',
        targetClass: 6,
        subjectId: SUBJECT_ID,
        questionCount: 5,
        newSessionId: SESSION_ID,
        newSessionToken: 'tok-1',
      })
    ).rejects.toThrow(AttemptOwnershipError);

    rpcSpy.mockResolvedValueOnce({
      data: null,
      error: {
        code: 'P0422',
        message: `Practice session "${SESSION_ID}" has expired at 2026-12-13`,
      },
    });

    await expect(
      repo.startOrResumeSessionTx({
        studentUserId: STUDENT_ID,
        examSlug: 'aissee',
        targetClass: 6,
        subjectId: SUBJECT_ID,
        questionCount: 5,
        newSessionId: '66666666-6666-4666-8666-666666666666',
        newSessionToken: 'tok-1',
      })
    ).rejects.toSatisfy((err: unknown) => {
      return (
        err instanceof PracticeSessionExpiredError &&
        err.expiredSessionId === SESSION_ID
      );
    });

    rpcSpy.mockResolvedValueOnce({
      data: null,
      error: { code: 'P0409', message: 'Practice sync version conflict' },
    });

    await expect(
      repo.syncResponsesTx({
        sessionId: SESSION_ID,
        studentUserId: STUDENT_ID,
        sessionToken: 'tok-1',
        expectedSyncVersion: 0,
        responses: { [QUESTION_ID]: 'B' },
      })
    ).rejects.toThrow(PracticeSessionConflictError);
  });
});
