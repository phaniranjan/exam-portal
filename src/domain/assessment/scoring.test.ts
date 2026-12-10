import { describe, expect, it } from 'vitest';
import {
  AssessmentScoringError,
  InvalidResponseError,
  InvalidScoringConfigurationError,
} from './errors';
import { evaluateQuestionResponse, scoreAssessment } from './scoring';
import type {
  AssessmentOption,
  AssessmentQuestion,
  QuestionAnswerKey,
  ScoringConfig,
  StudentResponse,
} from './types';

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value as Record<string, unknown>)) {
      deepFreeze((value as Record<string, unknown>)[key]);
    }
  }
  return value;
}

function makeOptions(ids: readonly string[] = ['A', 'B', 'C', 'D']): readonly AssessmentOption[] {
  return ids.map((id) => ({ id, content: `Option ${id}` }));
}

function makeQuestion(
  id: string,
  questionNumber: number,
  section: string,
  overrides: Partial<AssessmentQuestion> = {}
): AssessmentQuestion {
  return {
    id,
    questionNumber,
    section,
    options: makeOptions(),
    ...overrides,
  };
}

const sampleQuestions: readonly AssessmentQuestion[] = deepFreeze([
  makeQuestion('q-1', 1, 'Mathematics', { positiveMarks: 3, negativeMarks: 0 }),
  makeQuestion('q-2', 2, 'Mathematics', { positiveMarks: 3, negativeMarks: 0 }),
  makeQuestion('q-3', 3, 'Intelligence', { positiveMarks: 2, negativeMarks: 0 }),
  makeQuestion('q-4', 4, 'Language', { positiveMarks: 2, negativeMarks: 0 }),
  makeQuestion('q-5', 5, 'Language', { positiveMarks: 2, negativeMarks: 0 }),
]);

const sampleAnswerKeys: readonly QuestionAnswerKey[] = deepFreeze([
  { questionId: 'q-1', correctOptionId: 'A' },
  { questionId: 'q-2', correctOptionId: 'B' },
  { questionId: 'q-3', correctOptionId: 'C' },
  { questionId: 'q-4', correctOptionId: 'D' },
  { questionId: 'q-5', correctOptionId: 'A' },
]);

describe('Assessment scoring domain', () => {
  describe('core outcome scenarios (all correct, all incorrect, unanswered, mixed)', () => {
    it.each([
      {
        name: 'all answers correct',
        responses: [
          { questionId: 'q-1', selectedOptionId: 'A' },
          { questionId: 'q-2', selectedOptionId: 'B' },
          { questionId: 'q-3', selectedOptionId: 'C' },
          { questionId: 'q-4', selectedOptionId: 'D' },
          { questionId: 'q-5', selectedOptionId: 'A' },
        ] satisfies readonly StudentResponse[],
        expected: {
          totalQuestions: 5,
          totalScore: 12,
          rawScore: 12,
          maxScore: 12,
          percentage: 100,
          accuracy: 100,
          correctCount: 5,
          incorrectCount: 0,
          unansweredCount: 0,
        },
      },
      {
        name: 'all answers incorrect without negative marking',
        responses: [
          { questionId: 'q-1', selectedOptionId: 'B' },
          { questionId: 'q-2', selectedOptionId: 'A' },
          { questionId: 'q-3', selectedOptionId: 'D' },
          { questionId: 'q-4', selectedOptionId: 'C' },
          { questionId: 'q-5', selectedOptionId: 'D' },
        ] satisfies readonly StudentResponse[],
        expected: {
          totalQuestions: 5,
          totalScore: 0,
          rawScore: 0,
          maxScore: 12,
          percentage: 0,
          accuracy: 0,
          correctCount: 0,
          incorrectCount: 5,
          unansweredCount: 0,
        },
      },
      {
        name: 'all questions unanswered via omitted responses',
        responses: [] satisfies readonly StudentResponse[],
        expected: {
          totalQuestions: 5,
          totalScore: 0,
          rawScore: 0,
          maxScore: 12,
          percentage: 0,
          accuracy: 0,
          correctCount: 0,
          incorrectCount: 0,
          unansweredCount: 5,
        },
      },
      {
        name: 'all questions unanswered via explicit null selection',
        responses: [
          { questionId: 'q-1', selectedOptionId: null },
          { questionId: 'q-2', selectedOptionId: null },
          { questionId: 'q-3', selectedOptionId: null },
          { questionId: 'q-4', selectedOptionId: null },
          { questionId: 'q-5', selectedOptionId: null },
        ] satisfies readonly StudentResponse[],
        expected: {
          totalQuestions: 5,
          totalScore: 0,
          rawScore: 0,
          maxScore: 12,
          percentage: 0,
          accuracy: 0,
          correctCount: 0,
          incorrectCount: 0,
          unansweredCount: 5,
        },
      },
      {
        name: 'mixed correct, incorrect, and unanswered responses',
        responses: [
          { questionId: 'q-1', selectedOptionId: 'A' }, // +3
          { questionId: 'q-2', selectedOptionId: 'C' }, // 0 (wrong)
          { questionId: 'q-3', selectedOptionId: null }, // 0 (unanswered)
          { questionId: 'q-4', selectedOptionId: 'D' }, // +2
          // q-5 omitted -> unanswered
        ] satisfies readonly StudentResponse[],
        expected: {
          totalQuestions: 5,
          totalScore: 5,
          rawScore: 5,
          maxScore: 12,
          percentage: 41.67,
          accuracy: 66.67,
          correctCount: 2,
          incorrectCount: 1,
          unansweredCount: 2,
        },
      },
    ])('$name', ({ responses, expected }) => {
      const result = scoreAssessment({
        questions: sampleQuestions,
        answerKeys: sampleAnswerKeys,
        responses: deepFreeze(responses),
      });

      expect(result.totalQuestions).toBe(expected.totalQuestions);
      expect(result.totalScore).toBe(expected.totalScore);
      expect(result.rawScore).toBe(expected.rawScore);
      expect(result.maxScore).toBe(expected.maxScore);
      expect(result.percentage).toBe(expected.percentage);
      expect(result.accuracy).toBe(expected.accuracy);
      expect(result.correctCount).toBe(expected.correctCount);
      expect(result.incorrectCount).toBe(expected.incorrectCount);
      expect(result.unansweredCount).toBe(expected.unansweredCount);
      expect(result.questionEvaluations).toHaveLength(5);
    });
  });

  describe('section-wise aggregation', () => {
    it('aggregates scores per section in first-seen order without premature flooring', () => {
      const questions: readonly AssessmentQuestion[] = [
        makeQuestion('q-1', 1, 'Mathematics', { positiveMarks: 4, negativeMarks: 1 }),
        makeQuestion('q-2', 2, 'Intelligence', { positiveMarks: 2, negativeMarks: 1 }),
        makeQuestion('q-3', 3, 'Mathematics', { positiveMarks: 4, negativeMarks: 1 }),
        makeQuestion('q-4', 4, 'Language', { positiveMarks: 2, negativeMarks: 0 }),
      ];
      const answerKeys: readonly QuestionAnswerKey[] = [
        { questionId: 'q-1', correctOptionId: 'A' },
        { questionId: 'q-2', correctOptionId: 'B' },
        { questionId: 'q-3', correctOptionId: 'C' },
        { questionId: 'q-4', correctOptionId: 'D' },
      ];
      const responses: readonly StudentResponse[] = [
        { questionId: 'q-1', selectedOptionId: 'A' }, // Math +4
        { questionId: 'q-2', selectedOptionId: 'A' }, // Intel -1
        { questionId: 'q-3', selectedOptionId: 'B' }, // Math -1
        // q-4 unanswered -> Language 0
      ];

      const result = scoreAssessment({
        questions,
        answerKeys,
        responses,
        config: { negativeMarkingEnabled: true },
      });

      // Overall raw sum is (+4 - 1) + (-1) + 0 = +2; section summaries preserve rawScore without independent flooring
      expect(result.rawScore).toBe(2);
      expect(result.totalScore).toBe(2);
      expect(result.maxScore).toBe(12);
      expect(result.sectionSummaries).toEqual([
        {
          section: 'Mathematics',
          totalQuestions: 2,
          correctCount: 1,
          incorrectCount: 1,
          unansweredCount: 0,
          rawScore: 3,
          maxScore: 8,
          percentage: 37.5,
          accuracy: 50,
        },
        {
          section: 'Intelligence',
          totalQuestions: 1,
          correctCount: 0,
          incorrectCount: 1,
          unansweredCount: 0,
          rawScore: -1,
          maxScore: 2,
          percentage: 0,
          accuracy: 0,
        },
        {
          section: 'Language',
          totalQuestions: 1,
          correctCount: 0,
          incorrectCount: 0,
          unansweredCount: 1,
          rawScore: 0,
          maxScore: 2,
          percentage: 0,
          accuracy: 0,
        },
      ]);
    });
  });

  describe('negative marking, zero marks, and score floor rules', () => {
    it('applies configured paper-level and question-level negative marks when enabled', () => {
      const questions: readonly AssessmentQuestion[] = [
        makeQuestion('q-1', 1, 'Math'),
        makeQuestion('q-2', 2, 'Math', { positiveMarks: 4, negativeMarks: 1 }),
        makeQuestion('q-3', 3, 'Math'),
      ];
      const answerKeys: readonly QuestionAnswerKey[] = [
        { questionId: 'q-1', correctOptionId: 'A' },
        { questionId: 'q-2', correctOptionId: 'B' },
        { questionId: 'q-3', correctOptionId: 'C' },
      ];
      const responses: readonly StudentResponse[] = [
        { questionId: 'q-1', selectedOptionId: 'A' }, // +2
        { questionId: 'q-2', selectedOptionId: 'A' }, // -1
        { questionId: 'q-3', selectedOptionId: 'A' }, // -0.5
      ];

      const result = scoreAssessment({
        questions,
        answerKeys,
        responses,
        config: {
          defaultPositiveMarks: 2,
          defaultNegativeMarks: 0.5,
          negativeMarkingEnabled: true,
        },
      });

      expect(result.rawScore).toBe(0.5);
      expect(result.totalScore).toBe(0.5);
      expect(result.maxScore).toBe(8);
    });

    it('enforces default overall score floor of 0 while preserving negative raw section scores', () => {
      const result = scoreAssessment({
        questions: [
          makeQuestion('q-1', 1, 'Mathematics', { positiveMarks: 2, negativeMarks: 1 }),
          makeQuestion('q-2', 2, 'Intelligence', { positiveMarks: 2, negativeMarks: 1.5 }),
        ],
        answerKeys: [
          { questionId: 'q-1', correctOptionId: 'A' },
          { questionId: 'q-2', correctOptionId: 'B' },
        ],
        responses: [
          { questionId: 'q-1', selectedOptionId: 'D' },
          { questionId: 'q-2', selectedOptionId: 'D' },
        ],
        config: { negativeMarkingEnabled: true },
      });

      expect(result.rawScore).toBe(-2.5);
      expect(result.totalScore).toBe(0);
      expect(result.percentage).toBe(0);
      expect(result.sectionSummaries[0]?.rawScore).toBe(-1);
      expect(result.sectionSummaries[1]?.rawScore).toBe(-1.5);
    });

    it('allows negative totalScore when scoreFloor is explicitly null', () => {
      const result = scoreAssessment({
        questions: [makeQuestion('q-1', 1, 'Math', { positiveMarks: 2, negativeMarks: 0.5 })],
        answerKeys: [{ questionId: 'q-1', correctOptionId: 'A' }],
        responses: [{ questionId: 'q-1', selectedOptionId: 'C' }],
        config: { negativeMarkingEnabled: true, scoreFloor: null },
      });

      expect(result.rawScore).toBe(-0.5);
      expect(result.totalScore).toBe(-0.5);
    });

    it('ignores per-question negativeMarks when negativeMarkingEnabled is false', () => {
      const result = scoreAssessment({
        questions: [
          makeQuestion('q-1', 1, 'Math', { positiveMarks: 3, negativeMarks: 1 }),
          makeQuestion('q-2', 2, 'Math', { positiveMarks: 3, negativeMarks: 1 }),
        ],
        answerKeys: [
          { questionId: 'q-1', correctOptionId: 'A' },
          { questionId: 'q-2', correctOptionId: 'B' },
        ],
        responses: [
          { questionId: 'q-1', selectedOptionId: 'A' },
          { questionId: 'q-2', selectedOptionId: 'D' },
        ],
        config: { negativeMarkingEnabled: false },
      });

      expect(result.totalScore).toBe(3);
      expect(result.rawScore).toBe(3);
      expect(result.questionEvaluations[1]?.marksAwarded).toBe(0);
    });

    it('defaults negativeMarkingEnabled to false when config is omitted even with negativeMarks metadata', () => {
      const result = scoreAssessment({
        questions: [
          makeQuestion('q-1', 1, 'Math', { positiveMarks: 3, negativeMarks: 1 }),
          makeQuestion('q-2', 2, 'Math', { positiveMarks: 3, negativeMarks: 1 }),
        ],
        answerKeys: [
          { questionId: 'q-1', correctOptionId: 'A' },
          { questionId: 'q-2', correctOptionId: 'B', negativeMarks: 0.5 },
        ],
        responses: [
          { questionId: 'q-1', selectedOptionId: 'A' },
          { questionId: 'q-2', selectedOptionId: 'D' },
        ],
      });

      expect(result.totalScore).toBe(3);
      expect(result.rawScore).toBe(3);
      expect(result.questionEvaluations[1]?.marksAwarded).toBe(0);
    });

    it('defaults negativeMarkingEnabled to false when omitted inside config even if defaultNegativeMarks is provided', () => {
      const result = scoreAssessment({
        questions: [
          makeQuestion('q-1', 1, 'Math'),
          makeQuestion('q-2', 2, 'Math', { negativeMarks: 0.5 }),
        ],
        answerKeys: [
          { questionId: 'q-1', correctOptionId: 'A' },
          { questionId: 'q-2', correctOptionId: 'B' },
        ],
        responses: [
          { questionId: 'q-1', selectedOptionId: 'A' },
          { questionId: 'q-2', selectedOptionId: 'D' },
        ],
        config: { defaultPositiveMarks: 4, defaultNegativeMarks: 1 },
      });

      expect(result.totalScore).toBe(4);
      expect(result.rawScore).toBe(4);
      expect(result.questionEvaluations[1]?.marksAwarded).toBe(0);
    });

    it('preserves explicit zero marks without falling back to default or 1', () => {
      const result = scoreAssessment({
        questions: [makeQuestion('q-zero', 1, 'Survey', { positiveMarks: 0, negativeMarks: 0 })],
        answerKeys: [{ questionId: 'q-zero', correctOptionId: 'A' }],
        responses: [{ questionId: 'q-zero', selectedOptionId: 'A' }],
        config: { defaultPositiveMarks: 4, defaultNegativeMarks: 1, negativeMarkingEnabled: true },
      });

      expect(result.totalScore).toBe(0);
      expect(result.maxScore).toBe(0);
      expect(result.percentage).toBe(0);
      expect(result.correctCount).toBe(1);
      expect(result.accuracy).toBe(100);
      expect(result.questionEvaluations[0]?.maxMarks).toBe(0);
      expect(result.questionEvaluations[0]?.marksAwarded).toBe(0);
    });
  });

  describe('empty assessment handling', () => {
    it('returns clean zeroed summary without NaN when questions array is empty', () => {
      const result = scoreAssessment({
        questions: [],
        answerKeys: [],
        responses: [],
      });

      expect(result).toEqual({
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
      });
    });
  });

  describe('canonical option IDs and option display order independence', () => {
    it('scores identically when option display order is shuffled', () => {
      const canonicalQuestion = makeQuestion('q-uuid', 1, 'Mathematics', {
        options: makeOptions(['opt-a', 'opt-b', 'opt-c', 'opt-d']),
        positiveMarks: 4,
        negativeMarks: 1,
      });
      const shuffledQuestion = makeQuestion('q-uuid', 1, 'Mathematics', {
        options: makeOptions(['opt-d', 'opt-b', 'opt-a', 'opt-c']),
        positiveMarks: 4,
        negativeMarks: 1,
      });
      const key: QuestionAnswerKey = { questionId: 'q-uuid', correctOptionId: 'opt-b' };
      const config: ScoringConfig = { negativeMarkingEnabled: true };

      const canonicalCorrect = evaluateQuestionResponse({
        question: canonicalQuestion,
        answerKey: key,
        response: { questionId: 'q-uuid', selectedOptionId: 'opt-b' },
        config,
      });
      const shuffledCorrect = evaluateQuestionResponse({
        question: shuffledQuestion,
        answerKey: key,
        response: { questionId: 'q-uuid', selectedOptionId: 'opt-b' },
        config,
      });
      const shuffledWrong = evaluateQuestionResponse({
        question: shuffledQuestion,
        answerKey: key,
        response: { questionId: 'q-uuid', selectedOptionId: 'opt-d' },
        config,
      });

      expect(shuffledCorrect).toEqual(canonicalCorrect);
      expect(shuffledCorrect.isCorrect).toBe(true);
      expect(shuffledCorrect.marksAwarded).toBe(4);
      expect(shuffledWrong.isCorrect).toBe(false);
      expect(shuffledWrong.marksAwarded).toBe(-1);
    });
  });

  describe('decimal marks and floating-point precision', () => {
    it('avoids IEEE-754 precision errors for decimal marks (0.1 + 0.2 and 1 - 0.2*3)', () => {
      const questions: readonly AssessmentQuestion[] = [
        makeQuestion('q-1', 1, 'Math', { positiveMarks: 0.1 }),
        makeQuestion('q-2', 2, 'Math', { positiveMarks: 0.2 }),
        makeQuestion('q-3', 3, 'Math', { positiveMarks: 1, negativeMarks: 0.2 }),
        makeQuestion('q-4', 4, 'Math', { positiveMarks: 1, negativeMarks: 0.2 }),
        makeQuestion('q-5', 5, 'Math', { positiveMarks: 1, negativeMarks: 0.2 }),
      ];
      const answerKeys: readonly QuestionAnswerKey[] = [
        { questionId: 'q-1', correctOptionId: 'A' },
        { questionId: 'q-2', correctOptionId: 'A' },
        { questionId: 'q-3', correctOptionId: 'A' },
        { questionId: 'q-4', correctOptionId: 'A' },
        { questionId: 'q-5', correctOptionId: 'A' },
      ];
      const responses: readonly StudentResponse[] = [
        { questionId: 'q-1', selectedOptionId: 'A' }, // +0.1
        { questionId: 'q-2', selectedOptionId: 'A' }, // +0.2 -> 0.3
        { questionId: 'q-3', selectedOptionId: 'B' }, // -0.2
        { questionId: 'q-4', selectedOptionId: 'B' }, // -0.2
        { questionId: 'q-5', selectedOptionId: 'B' }, // -0.2 -> total 0.3 + 1? wait no: 0.3 - 0.6 = -0.3
      ];

      // First test exact positive decimal addition (0.1 + 0.2 === 0.3) + subtraction cancellation (1 - 0.2*3 === 0.4)
      const exactResult = scoreAssessment({
        questions: [
          makeQuestion('p1', 1, 'Alpha', { positiveMarks: 0.1 }),
          makeQuestion('p2', 2, 'Alpha', { positiveMarks: 0.2 }),
          makeQuestion('p3', 3, 'Beta', { positiveMarks: 1 }),
          makeQuestion('p4', 4, 'Beta', { positiveMarks: 1, negativeMarks: 0.2 }),
          makeQuestion('p5', 5, 'Beta', { positiveMarks: 1, negativeMarks: 0.2 }),
          makeQuestion('p6', 6, 'Beta', { positiveMarks: 1, negativeMarks: 0.2 }),
        ],
        answerKeys: [
          { questionId: 'p1', correctOptionId: 'A' },
          { questionId: 'p2', correctOptionId: 'A' },
          { questionId: 'p3', correctOptionId: 'A' },
          { questionId: 'p4', correctOptionId: 'A' },
          { questionId: 'p5', correctOptionId: 'A' },
          { questionId: 'p6', correctOptionId: 'A' },
        ],
        responses: [
          { questionId: 'p1', selectedOptionId: 'A' }, // +0.1
          { questionId: 'p2', selectedOptionId: 'A' }, // +0.2 -> Alpha = 0.3 exact
          { questionId: 'p3', selectedOptionId: 'A' }, // +1.0
          { questionId: 'p4', selectedOptionId: 'B' }, // -0.2
          { questionId: 'p5', selectedOptionId: 'B' }, // -0.2
          { questionId: 'p6', selectedOptionId: 'B' }, // -0.2 -> Beta = 0.4 exact
        ],
        config: { negativeMarkingEnabled: true },
      });

      expect(exactResult.sectionSummaries[0]?.rawScore).toBe(0.3);
      expect(exactResult.sectionSummaries[1]?.rawScore).toBe(0.4);
      expect(exactResult.totalScore).toBe(0.7);
      expect(exactResult.maxScore).toBe(4.3);

      // Verify signed negative decimal total without floating-point artifacts
      const negativeResult = scoreAssessment({
        questions,
        answerKeys,
        responses,
        config: { negativeMarkingEnabled: true, scoreFloor: null },
      });
      expect(negativeResult.rawScore).toBe(-0.3);
      expect(negativeResult.maxScore).toBe(3.3);
    });
  });

  describe('invalid, duplicate, and malformed response inputs', () => {
    it.each([
      {
        name: 'invalid option ID not in question options',
        responses: [{ questionId: 'q-1', selectedOptionId: 'Z' }],
        expectedCode: 'INVALID_OPTION_ID',
      },
      {
        name: 'lowercase option ID when canonical ID is uppercase',
        responses: [{ questionId: 'q-1', selectedOptionId: 'a' }],
        expectedCode: 'INVALID_OPTION_ID',
      },
      {
        name: 'duplicate response for the same questionId',
        responses: [
          { questionId: 'q-1', selectedOptionId: 'A' },
          { questionId: 'q-1', selectedOptionId: 'B' },
        ],
        expectedCode: 'DUPLICATE_RESPONSE',
      },
      {
        name: 'response referencing an unknown questionId',
        responses: [{ questionId: 'q-unknown', selectedOptionId: 'A' }],
        expectedCode: 'UNKNOWN_QUESTION',
      },
      {
        name: 'blank questionId in response',
        responses: [{ questionId: '   ', selectedOptionId: 'A' }],
        expectedCode: 'MALFORMED_RESPONSE',
      },
      {
        name: 'empty string selectedOptionId instead of null',
        responses: [{ questionId: 'q-1', selectedOptionId: '' }],
        expectedCode: 'MALFORMED_RESPONSE',
      },
      {
        name: 'non-string selectedOptionId at runtime',
        responses: [
          { questionId: 'q-1', selectedOptionId: 42 as unknown as string },
        ],
        expectedCode: 'MALFORMED_RESPONSE',
      },
    ])('throws InvalidResponseError ($expectedCode) for $name', ({ responses, expectedCode }) => {
      try {
        scoreAssessment({
          questions: sampleQuestions,
          answerKeys: sampleAnswerKeys,
          responses,
        });
        expect.fail('Expected InvalidResponseError to be thrown');
      } catch (err) {
        expect(err).toBeInstanceOf(AssessmentScoringError);
        expect(err).toBeInstanceOf(InvalidResponseError);
        expect((err as InvalidResponseError).code).toBe(expectedCode);
      }
    });
  });

  describe('invalid scoring configuration and integrity guards', () => {
    it.each([
      {
        name: 'missing positiveMarks on both question and config',
        run: () =>
          scoreAssessment({
            questions: [makeQuestion('q-1', 1, 'Math')],
            answerKeys: [{ questionId: 'q-1', correctOptionId: 'A' }],
            responses: [],
          }),
      },
      {
        name: 'negative positiveMarks',
        run: () =>
          scoreAssessment({
            questions: [makeQuestion('q-1', 1, 'Math', { positiveMarks: -2 })],
            answerKeys: [{ questionId: 'q-1', correctOptionId: 'A' }],
            responses: [],
          }),
      },
      {
        name: 'NaN positiveMarks',
        run: () =>
          scoreAssessment({
            questions: [makeQuestion('q-1', 1, 'Math', { positiveMarks: Number.NaN })],
            answerKeys: [{ questionId: 'q-1', correctOptionId: 'A' }],
            responses: [],
          }),
      },
      {
        name: 'Infinity defaultPositiveMarks',
        run: () =>
          scoreAssessment({
            questions: [makeQuestion('q-1', 1, 'Math')],
            answerKeys: [{ questionId: 'q-1', correctOptionId: 'A' }],
            responses: [],
            config: { defaultPositiveMarks: Number.POSITIVE_INFINITY },
          }),
      },
      {
        name: 'negative defaultNegativeMarks magnitude',
        run: () =>
          scoreAssessment({
            questions: [makeQuestion('q-1', 1, 'Math', { positiveMarks: 4 })],
            answerKeys: [{ questionId: 'q-1', correctOptionId: 'A' }],
            responses: [],
            config: { negativeMarkingEnabled: true, defaultNegativeMarks: -0.25 },
          }),
      },
      {
        name: 'negative per-question negativeMarks magnitude',
        run: () =>
          scoreAssessment({
            questions: [makeQuestion('q-1', 1, 'Math', { positiveMarks: 4, negativeMarks: -1 })],
            answerKeys: [{ questionId: 'q-1', correctOptionId: 'A' }],
            responses: [],
            config: { negativeMarkingEnabled: true },
          }),
      },
      {
        name: 'positive scoreFloor (> 0)',
        run: () =>
          scoreAssessment({
            questions: [makeQuestion('q-1', 1, 'Math', { positiveMarks: 4 })],
            answerKeys: [{ questionId: 'q-1', correctOptionId: 'A' }],
            responses: [],
            config: { scoreFloor: 1 },
          }),
      },
      {
        name: 'missing answer key for a question',
        run: () =>
          scoreAssessment({
            questions: [makeQuestion('q-1', 1, 'Math', { positiveMarks: 4 })],
            answerKeys: [],
            responses: [],
          }),
      },
      {
        name: 'duplicate answer keys for the same question',
        run: () =>
          scoreAssessment({
            questions: [makeQuestion('q-1', 1, 'Math', { positiveMarks: 4 })],
            answerKeys: [
              { questionId: 'q-1', correctOptionId: 'A' },
              { questionId: 'q-1', correctOptionId: 'B' },
            ],
            responses: [],
          }),
      },
      {
        name: 'answerKey referencing non-existent option ID',
        run: () =>
          scoreAssessment({
            questions: [makeQuestion('q-1', 1, 'Math', { positiveMarks: 4 })],
            answerKeys: [{ questionId: 'q-1', correctOptionId: 'E' }],
            responses: [],
          }),
      },
      {
        name: 'duplicate question IDs in assessment',
        run: () =>
          scoreAssessment({
            questions: [
              makeQuestion('q-1', 1, 'Math', { positiveMarks: 4 }),
              makeQuestion('q-1', 2, 'Math', { positiveMarks: 4 }),
            ],
            answerKeys: [{ questionId: 'q-1', correctOptionId: 'A' }],
            responses: [],
          }),
      },
      {
        name: 'question with empty options list',
        run: () =>
          scoreAssessment({
            questions: [makeQuestion('q-1', 1, 'Math', { options: [], positiveMarks: 4 })],
            answerKeys: [{ questionId: 'q-1', correctOptionId: 'A' }],
            responses: [],
          }),
      },
      {
        name: 'question with duplicate option IDs',
        run: () =>
          scoreAssessment({
            questions: [
              makeQuestion('q-1', 1, 'Math', {
                options: makeOptions(['A', 'A', 'B', 'C']),
                positiveMarks: 4,
              }),
            ],
            answerKeys: [{ questionId: 'q-1', correctOptionId: 'A' }],
            responses: [],
          }),
      },
    ])('throws InvalidScoringConfigurationError for $name', ({ run }) => {
      expect(run).toThrow(InvalidScoringConfigurationError);
    });
  });

  describe('security and immutability guarantees', () => {
    it('never exposes answer keys in questionEvaluations, sectionSummaries, or result payloads', () => {
      const result = scoreAssessment({
        questions: sampleQuestions,
        answerKeys: sampleAnswerKeys,
        responses: [{ questionId: 'q-1', selectedOptionId: 'A' }],
      });

      const serialized = JSON.stringify(result);
      expect(serialized).not.toContain('correctOptionId');
      expect(serialized).not.toContain('correct_option');
      expect(serialized).not.toContain('explanation');
    });
  });
});
