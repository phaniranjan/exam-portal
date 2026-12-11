import { describe, expect, it, vi } from 'vitest';
vi.mock('server-only', () => ({}));
import {
  PUBLIC_EXAM_COLUMNS,
  PUBLIC_PASSAGE_COLUMNS,
  PUBLIC_QUESTION_COLUMNS,
  PUBLIC_TEST_PAPER_COLUMNS,
  toPublicExam,
  toPublicExamPaperBundle,
  toPublicPassage,
  toPublicQuestion,
  toPublicTestPaper,
  parseEvaluatedAttemptReview,
  type EvaluatedAttemptReview,
  type PublicQuestion,
} from '@/src/application/dto/exam';
import {
  assertNoAnswerKeyLeak,
  assertNoSessionTokenLeak,
  assertSafeStudentPayload,
} from '@/src/application/dto/serverAssertions';
import { mockExam, mockPassages, mockQuestions, mockTestPaper } from '@/lib/mockData';

describe('Public Exam DTO boundary', () => {
  it('defines explicit public column lists without wildcards or answer-key fields', () => {
    for (const columnList of [
      PUBLIC_EXAM_COLUMNS,
      PUBLIC_TEST_PAPER_COLUMNS,
      PUBLIC_PASSAGE_COLUMNS,
      PUBLIC_QUESTION_COLUMNS,
    ]) {
      expect(columnList).not.toContain('*');
    }

    const forbidden = [
      'correct_option',
      'explanation',
      'explanation_image_url',
      'revision_number',
      'is_current',
      'prepared_by',
      'approved_by',
      'approved_at',
    ];

    for (const field of forbidden) {
      expect(PUBLIC_QUESTION_COLUMNS).not.toContain(field);
    }
  });

  it('strips correct_option, explanation, and internal metadata in toPublicQuestion', () => {
    const dirtyQuestion = {
      ...mockQuestions[0],
      options: JSON.stringify({
        A: 'Opt A',
        B: 'Opt B',
        C: 'Opt C',
        D: 'Opt D',
      }),
      revision_number: 2,
      is_current: true,
      prepared_by: 'author-uuid',
      approved_by: 'reviewer-uuid',
      approved_at: '2026-01-01T00:00:00.000Z',
      answer_key: { correct_option: 'C' },
    };

    const publicQuestion: PublicQuestion = toPublicQuestion(dirtyQuestion);

    expect(publicQuestion).toEqual({
      id: mockQuestions[0].id,
      paper_id: mockQuestions[0].paper_id,
      passage_id: mockQuestions[0].passage_id,
      section: mockQuestions[0].section,
      question_number: mockQuestions[0].question_number,
      question_text: mockQuestions[0].question_text,
      diagram_url: mockQuestions[0].diagram_url,
      options: {
        A: 'Opt A',
        B: 'Opt B',
        C: 'Opt C',
        D: 'Opt D',
      },
      marks: mockQuestions[0].marks,
      negative_marks: mockQuestions[0].negative_marks,
      created_at: mockQuestions[0].created_at,
    });

    expect('correct_option' in publicQuestion).toBe(false);
    expect('explanation' in publicQuestion).toBe(false);
    expect('revision_number' in publicQuestion).toBe(false);
    expect('prepared_by' in publicQuestion).toBe(false);
    expect('approved_by' in publicQuestion).toBe(false);
    expect('answer_key' in publicQuestion).toBe(false);
  });

  it('strips unknown properties from paper, passage, exam, and bundle mappers', () => {
    const dirtyPaper = { ...mockTestPaper, internal_notes: 'secret note' };
    const dirtyPassage = { ...mockPassages[0], reviewer_comment: 'internal' };
    const dirtyExam = { ...mockExam, internal_flag: true };

    const publicPaper = toPublicTestPaper(dirtyPaper);
    const publicPassage = toPublicPassage(dirtyPassage);
    const publicExam = toPublicExam(dirtyExam);
    const bundle = toPublicExamPaperBundle({
      paper: dirtyPaper,
      questions: mockQuestions,
      passages: [dirtyPassage],
      exam: dirtyExam,
    });

    expect('internal_notes' in publicPaper).toBe(false);
    expect('reviewer_comment' in publicPassage).toBe(false);
    expect('internal_flag' in publicExam).toBe(false);
    expect(bundle.questions).toHaveLength(mockQuestions.length);

    const serialized = JSON.stringify(bundle);
    expect(serialized).not.toContain('correct_option');
    expect(serialized).not.toContain('explanation');
    expect(serialized).not.toContain(mockQuestions[0].explanation as string);
    expect(() => assertNoAnswerKeyLeak(bundle)).not.toThrow();
  });

  it('assertNoAnswerKeyLeak throws if answer-key or service-role fields appear anywhere', () => {
    expect(() =>
      assertNoAnswerKeyLeak({
        questions: [{ id: 'q1', correct_option: 'A' }],
      })
    ).toThrow();

    expect(() =>
      assertNoAnswerKeyLeak({
        questions: [{ id: 'q1', explanation: 'Because math.' }],
      })
    ).toThrow();

    expect(() =>
      assertNoAnswerKeyLeak({
        SUPABASE_SERVICE_ROLE_KEY: 'secret',
      })
    ).toThrow();
  });

  it('keeps EvaluatedAttemptReview separate from PublicQuestion for post-evaluation review', () => {
    const review: EvaluatedAttemptReview = {
      attemptId: 'attempt-123',
      paperId: 'paper-1',
      score: 3,
      maxScore: 3,
      percentage: 100,
      correctCount: 1,
      incorrectCount: 0,
      unansweredCount: 0,
      timeTakenSeconds: 45,
      answerKey: [
        {
          questionId: 'q1',
          questionNumber: 1,
          section: 'Mathematics',
          questionText: '2 + 2 = ?',
          userOption: 'B',
          correctOption: 'B',
          isCorrect: true,
          marks: 3,
          explanation: 'Basic addition',
        },
      ],
    };

    expect(review.answerKey[0].correctOption).toBe('B');
    expect(review.answerKey[0].explanation).toBe('Basic addition');
  });

  it('validates EvaluatedAttemptReview at runtime and rejects malformed payloads', () => {
    const valid = {
      attemptId: 'attempt-123',
      paperId: 'paper-1',
      score: 3,
      maxScore: 3,
      percentage: 100,
      correctCount: 1,
      incorrectCount: 0,
      unansweredCount: 0,
      timeTakenSeconds: 45,
      extraIgnoredField: 'strip-me',
      answerKey: [
        {
          questionId: 'q1',
          questionNumber: 1,
          section: 'Mathematics',
          questionText: '2 + 2 = ?',
          userOption: 'B',
          correctOption: 'B',
          isCorrect: true,
          marks: 3,
          explanation: null,
        },
      ],
    };

    const parsed = parseEvaluatedAttemptReview(valid);
    expect(parsed).not.toBeNull();
    expect(parsed?.attemptId).toBe('attempt-123');
    expect('extraIgnoredField' in (parsed as Record<string, unknown>)).toBe(false);

    expect(parseEvaluatedAttemptReview(null)).toBeNull();
    expect(parseEvaluatedAttemptReview({ ...valid, attemptId: '  ' })).toBeNull();
    expect(parseEvaluatedAttemptReview({ ...valid, score: '3' })).toBeNull();
    expect(parseEvaluatedAttemptReview({ ...valid, score: Number.NaN })).toBeNull();
    expect(parseEvaluatedAttemptReview({ ...valid, answerKey: 'invalid' })).toBeNull();
    expect(
      parseEvaluatedAttemptReview({
        ...valid,
        answerKey: [{ questionId: 'q1', isCorrect: 'yes' }],
      })
    ).toBeNull();
  });

  it('assertNoSessionTokenLeak and assertSafeStudentPayload reject activeSessionToken, active_session_token, and auth session secrets', () => {
    expect(() =>
      assertNoSessionTokenLeak({ activeAttempt: { activeSessionToken: 'tok-1' } })
    ).toThrow(/activeSessionToken/i);
    expect(() =>
      assertNoSessionTokenLeak({ active_session_token: 'tok-2' })
    ).toThrow(/active_session_token/i);
    expect(() =>
      assertSafeStudentPayload({ profile: { sessionToken: 'tok-3' } })
    ).toThrow(/sessionToken/i);
    expect(() =>
      assertSafeStudentPayload({ profile: { id: 'stu-1', displayName: 'Aarav' } })
    ).not.toThrow();
  });
});
