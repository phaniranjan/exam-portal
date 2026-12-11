import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type {
  StudentResultDetailDto,
  StudentResultsHistoryDto,
} from '@/src/application/dto/studentResults';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));

describe('Phase 2.5 Student Results UI rendering (TDD)', () => {
  it('renders results history, summary metrics, and attempt detail with section breakdown & solutions safely', async () => {
    const { default: ResultsHistoryClient } = await import(
      '@/components/results/ResultsHistoryClient'
    );
    const { default: AttemptResultDetailClient } = await import(
      '@/components/results/AttemptResultDetailClient'
    );

    const history: StudentResultsHistoryDto = {
      profile: { id: 'stu-1', displayName: 'Aarav', targetClass: 6 },
      summary: {
        totalEvaluatedAttempts: 1,
        averagePercentage: 75,
        averageAccuracy: 75,
        bestPercentage: 75,
      },
      attempts: [
        {
          attemptId: 'att-1',
          paperId: 'paper-1',
          paperTitle: 'AISSEE 2024 Model Paper',
          paperYear: 2024,
          targetClass: 6,
          examSlug: 'aissee',
          examName: 'AISSEE Sainik School',
          submissionReason: 'USER_SUBMITTED',
          startedAt: '2026-12-11T16:00:00.000Z',
          submittedAt: '2026-12-11T16:15:00.000Z',
          evaluatedAt: '2026-12-11T16:15:01.000Z',
          timeTakenSeconds: 900,
          totalScore: 9,
          maxScore: 12,
          percentage: 75,
          accuracy: 75,
          correctCount: 3,
          incorrectCount: 1,
          unansweredCount: 0,
          evaluationRevision: 1,
          percentageDeltaFromPrevious: null,
        },
      ],
    };

    const histHtml = renderToStaticMarkup(
      React.createElement(ResultsHistoryClient, { initialHistory: history })
    );
    expect(histHtml).toContain('AISSEE 2024 Model Paper');
    expect(histHtml).toContain('75%');
    expect(histHtml).toContain('15:00');
    expect(histHtml).toContain('/results/att-1');
    expect(histHtml).not.toContain('correctOption');

    const detail: StudentResultDetailDto = {
      attemptId: 'att-1',
      paperId: 'paper-1',
      paperTitle: 'AISSEE 2024 Model Paper',
      paperYear: 2024,
      targetClass: 6,
      examSlug: 'aissee',
      examName: 'AISSEE Sainik School',
      submissionReason: 'USER_SUBMITTED',
      startedAt: '2026-12-11T16:00:00.000Z',
      submittedAt: '2026-12-11T16:15:00.000Z',
      evaluatedAt: '2026-12-11T16:15:01.000Z',
      timeTakenSeconds: 900,
      evaluationId: 'eval-1',
      evaluationRevision: 1,
      evaluationReason: 'INITIAL_SUBMISSION',
      scoringAlgorithmVersion: 'assessment-v1',
      totalScore: 9,
      rawScore: 9,
      maxScore: 12,
      percentage: 75,
      accuracy: 75,
      correctCount: 3,
      incorrectCount: 1,
      unansweredCount: 0,
      sectionBreakdown: [
        {
          section: 'Mathematics',
          totalQuestions: 2,
          correctCount: 2,
          incorrectCount: 0,
          unansweredCount: 0,
          rawScore: 6,
          maxScore: 6,
          percentage: 100,
          accuracy: 100,
        },
      ],
      historicalComparison: {
        attemptNumber: 1,
        totalAttemptsOnPaper: 1,
        bestPercentage: 75,
        previousScore: null,
        previousPercentage: null,
        percentageDelta: null,
        attempts: [],
      },
      answerReviewAvailable: true,
      answerReview: [
        {
          questionId: 'q-1',
          questionNumber: 1,
          section: 'Mathematics',
          questionText: 'Calculate $\\frac{1}{2} + \\frac{1}{4}$.',
          userOption: 'A',
          correctOption: 'A',
          isCorrect: true,
          marks: 3,
          explanation: 'Common denominator is 4.',
        },
      ],
    };

    const detailHtml = renderToStaticMarkup(
      React.createElement(AttemptResultDetailClient, { initialDetail: detail })
    );
    expect(detailHtml).toContain('AISSEE 2024 Model Paper');
    expect(detailHtml).toContain('Mathematics');
    expect(detailHtml).toContain('Common denominator is 4.');
    expect(detailHtml).toContain('9 / 12');
    expect(detailHtml).not.toContain('SUPABASE_SERVICE_ROLE_KEY');
  });
});
