import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { StudentSubjectAnalyticsDto } from '@/src/application/dto/studentSubjectAnalytics';

describe('Phase 3.3.2 StudentSubjectAnalyticsSection rendering (TDD)', () => {
  it('renders subject cards, weak-subject alert, accessible trend bars, and zero-secret markup', async () => {
    const { default: StudentSubjectAnalyticsSection } = await import(
      '@/components/analytics/StudentSubjectAnalyticsSection'
    );

    const payload: StudentSubjectAnalyticsDto = {
      serverTime: '2026-12-13T16:00:00.000Z',
      profile: {
        id: 'stu-1',
        displayName: 'Aarav Sharma',
        targetClass: 6,
      },
      filters: {
        examSlug: null,
        targetClass: 6,
        fromDate: null,
        toDate: null,
        trendLimit: 20,
      },
      populationScope: {
        allFilteredAttemptsSummarized: 2,
        recentAttemptsShownInTrend: 1,
        trendLimit: 20,
        isTrendTruncated: true,
      },
      thresholds: {
        minCompletedAttempts: 2,
        minAnsweredQuestions: 5,
        accuracyThreshold: 60,
        scorePercentageThreshold: 50,
      },
      totalCompletedAttempts: 2,
      weakSubjects: [
        {
          subjectId: 'subj-math',
          subjectSlug: 'mathematics',
          subjectName: 'Mathematics',
          accuracyPercentage: 40,
          averageScorePercentage: 33.33,
          completedAttemptsCount: 2,
          answeredQuestions: 5,
          reason: 'Accuracy (40%) is below 60%',
        },
      ],
      subjects: [
        {
          subjectId: 'subj-math',
          subjectSlug: 'mathematics',
          subjectName: 'Mathematics',
          displayOrder: 1,
          completedAttemptsCount: 2,
          totalQuestions: 6,
          answeredQuestions: 5,
          correctCount: 2,
          incorrectCount: 3,
          unansweredCount: 1,
          totalMarksAvailable: 18,
          marksObtained: 6,
          accuracyPercentage: 40,
          averageScorePercentage: 33.33,
          weakSubjectStatus: 'needs_improvement',
          isWeak: true,
          latestPerformance: {
            attemptId: 'att-2',
            paperId: 'p-2',
            paperTitle: 'AISSEE Mock 2',
            submittedAt: '2026-12-12T10:00:00.000Z',
            evaluatedAt: '2026-12-12T10:00:01.000Z',
            marksObtained: 3,
            totalMarksAvailable: 9,
            scorePercentage: 33.33,
            accuracyPercentage: 50,
          },
          bestPerformance: {
            attemptId: 'att-1',
            paperId: 'p-1',
            paperTitle: 'AISSEE Mock 1',
            submittedAt: '2026-12-10T10:00:00.000Z',
            evaluatedAt: '2026-12-10T10:00:01.000Z',
            marksObtained: 3,
            totalMarksAvailable: 9,
            scorePercentage: 33.33,
            accuracyPercentage: 33.33,
          },
        },
      ],
      trend: [
        {
          attemptId: 'att-1',
          paperId: 'p-1',
          paperTitle: 'AISSEE Mock 1',
          examSlug: 'aissee',
          examName: 'AISSEE',
          targetClass: 6,
          completedAt: '2026-12-10T10:00:00.000Z',
          subjects: [
            {
              subjectId: 'subj-math',
              subjectSlug: 'mathematics',
              subjectName: 'Mathematics',
              displayOrder: 1,
              marksObtained: 3,
              totalMarksAvailable: 9,
              scorePercentage: 33.33,
              accuracyPercentage: 33.33,
              questionCount: 3,
              correctCount: 1,
              incorrectCount: 2,
              unansweredCount: 0,
            },
          ],
        },
      ],
    };

    const html = renderToStaticMarkup(
      React.createElement(StudentSubjectAnalyticsSection, { initialAnalytics: payload })
    );

    expect(html).toContain('Subject-wise Performance');
    expect(html).toContain('All filtered attempts summarized:');
    expect(html).toContain('Recent attempts shown:');
    expect(html).toContain('Accuracy (excludes skipped)');
    expect(html).toContain('excludes skipped questions');
    expect(html).toContain('Mathematics');
    expect(html).toContain('Needs Improvement');
    expect(html).toContain('40%');
    expect(html).toContain('6 / 18');
    expect(html).toContain('AISSEE Mock 1');
    expect(html).not.toContain('correctOption');
    expect(html).not.toContain('SUPABASE_SERVICE_ROLE_KEY');
  });

  it('renders clean empty state when no completed attempts exist', async () => {
    const { default: StudentSubjectAnalyticsSection } = await import(
      '@/components/analytics/StudentSubjectAnalyticsSection'
    );

    const emptyPayload: StudentSubjectAnalyticsDto = {
      serverTime: '2026-12-13T16:00:00.000Z',
      profile: {
        id: 'stu-1',
        displayName: 'Aarav Sharma',
        targetClass: 6,
      },
      filters: {
        examSlug: null,
        targetClass: 6,
        fromDate: null,
        toDate: null,
        trendLimit: 20,
      },
      populationScope: {
        allFilteredAttemptsSummarized: 0,
        recentAttemptsShownInTrend: 0,
        trendLimit: 20,
        isTrendTruncated: false,
      },
      thresholds: {
        minCompletedAttempts: 2,
        minAnsweredQuestions: 5,
        accuracyThreshold: 60,
        scorePercentageThreshold: 50,
      },
      totalCompletedAttempts: 0,
      weakSubjects: [],
      subjects: [],
      trend: [],
    };

    const html = renderToStaticMarkup(
      React.createElement(StudentSubjectAnalyticsSection, { initialAnalytics: emptyPayload })
    );
    expect(html).toContain('No completed assessments yet');
  });
});
