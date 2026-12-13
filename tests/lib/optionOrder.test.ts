import { describe, expect, it } from 'vitest';
import { getDisplayOptionOrder, resolveDisplayedOptionLabel } from '@/lib/optionOrder';
import { parseEvaluatedAttemptReview } from '@/src/application/dto/exam';

describe('optionOrder helpers and review DTO parsing', () => {
  it('normalizes canonical option order with fallback keys and no duplicates', () => {
    expect(getDisplayOptionOrder(null)).toEqual(['A', 'B', 'C', 'D']);
    expect(getDisplayOptionOrder(['C', 'A', 'D', 'B'])).toEqual(['C', 'A', 'D', 'B']);
    expect(getDisplayOptionOrder(['D', 'D', 'B'])).toEqual(['D', 'B', 'A', 'C']);
  });

  it('maps canonical option IDs back to the visual display label shown to the student', () => {
    const shuffled = ['C', 'D', 'A', 'B'];
    expect(resolveDisplayedOptionLabel('C', shuffled)).toBe('A');
    expect(resolveDisplayedOptionLabel('D', shuffled)).toBe('B');
    expect(resolveDisplayedOptionLabel('A', shuffled)).toBe('C');
    expect(resolveDisplayedOptionLabel('B', shuffled)).toBe('D');
    expect(resolveDisplayedOptionLabel(null, shuffled)).toBeNull();
    expect(resolveDisplayedOptionLabel('B', null)).toBe('B');
  });

  it('preserves displayedOptionOrder and displayedOptions in parseEvaluatedAttemptReview', () => {
    const parsed = parseEvaluatedAttemptReview({
      attemptId: 'att-1',
      paperId: 'paper-1',
      score: 4,
      maxScore: 4,
      percentage: 100,
      correctCount: 1,
      incorrectCount: 0,
      unansweredCount: 0,
      timeTakenSeconds: 45,
      answerKey: [
        {
          questionId: 'q-1',
          questionNumber: 1,
          section: 'Mathematics',
          questionText: '2 + 2 = ?',
          userOption: 'C',
          correctOption: 'C',
          isCorrect: true,
          marks: 4,
          explanation: 'Basic addition',
          displayedOptionOrder: ['C', 'A', 'D', 'B'],
          displayedOptions: { C: '4', A: '3', D: '5', B: '6' },
        },
      ],
    });

    expect(parsed).not.toBeNull();
    expect(parsed?.answerKey[0]?.displayedOptionOrder).toEqual(['C', 'A', 'D', 'B']);
    expect(parsed?.answerKey[0]?.displayedOptions).toEqual({
      C: '4',
      A: '3',
      D: '5',
      B: '6',
    });
  });
});
