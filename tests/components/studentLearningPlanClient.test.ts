import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { StudentLearningPlanPrioritiesDto } from '@/src/application/dto/studentLearningPlan';

vi.mock('next/navigation', () => ({
  useRouter: () => ({
    push: vi.fn(),
    replace: vi.fn(),
    refresh: vi.fn(),
  }),
}));

describe('Phase 3.3.3.2 Student Learning Plan UI & Safe Action Navigation (TDD)', () => {
  it('validates internal action destinations strictly and rejects external or unsafe hrefs', async () => {
    const { sanitizeLearningPlanHref, isSafeLearningPlanActionHref } = await import(
      '@/lib/learningPlanNavigation'
    );

    expect(isSafeLearningPlanActionHref('/mocks/mock-123')).toBe(true);
    expect(isSafeLearningPlanActionHref('/practice/paper_abc-1')).toBe(true);
    expect(sanitizeLearningPlanHref('/mocks/mock-123')).toBe('/mocks/mock-123');
    expect(sanitizeLearningPlanHref('/practice/paper_abc-1')).toBe('/practice/paper_abc-1');

    for (const unsafe of [
      '',
      '   ',
      'https://evil.example.com/mocks/mock-1',
      'http://localhost:3000/mocks/mock-1',
      '//evil.example.com/mocks/mock-1',
      'javascript:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      '/admin/questions',
      '/api/student/learning-plan/priorities',
      '/mocks/../admin',
      '/mocks/mock-1?redirect=https://evil.com',
      '/practice/paper-1#fragment',
    ]) {
      expect(isSafeLearningPlanActionHref(unsafe)).toBe(false);
      expect(sanitizeLearningPlanHref(unsafe)).toBeNull();
    }
  });

  it('renders priority summary, ordered subject cards across all states, availability, safe actions, and empty paper state without leaks', async () => {
    const { default: StudentLearningPlanClient } = await import(
      '@/components/learning-plan/StudentLearningPlanClient'
    );

    const payload: StudentLearningPlanPrioritiesDto = {
      serverTime: '2026-12-13T18:00:00.000Z',
      profile: {
        id: 'stu-1',
        displayName: 'Aarav Sharma',
        targetClass: 6,
      },
      exam: {
        id: 'exam-aissee',
        slug: 'aissee',
        name: 'AISSEE',
        targetClass: 6,
      },
      populationScope: {
        includesAllActiveCurriculumSubjects: true,
        excludedLegacyUnattributedSubjects: false,
        excludedLegacySubjectsCount: 0,
        freshnessBasis:
          'Questions in published subject pool not present in the student’s persisted evaluated attempt history (attempt_evaluation_items).',
      },
      thresholds: {
        minCompletedAttempts: 2,
        minAnsweredQuestions: 5,
        accuracyThreshold: 60,
        scorePercentageThreshold: 50,
      },
      summary: {
        totalSubjects: 4,
        needsAttentionCount: 1,
        insufficientDataCount: 2,
        onTrackCount: 1,
        untouchedSubjectsCount: 1,
      },
      subjects: [
        {
          priorityRank: 1,
          priorityTier: 'HIGH',
          subjectId: 'subj-math',
          subjectSlug: 'mathematics',
          subjectName: 'Mathematics',
          displayOrder: 1,
          status: 'NEEDS_ATTENTION',
          recommendationCode: 'WEAK_SUBJECT',
          recommendationLabel: 'Needs attention',
          reason: 'Accuracy (45%) and average score (42%) are below targets (60% / 50%).',
          hasBaseline: true,
          evidence: {
            completedAttempts: 3,
            answeredQuestions: 30,
            accuracyPercentage: 45,
            scorePercentage: 42,
          },
          availability: {
            eligiblePublishedQuestionsCount: 120,
            freshQuestionsCount: 90,
          },
          recommendedPaperActions: [
            {
              paperId: 'mock-math-1',
              title: 'AISSEE Class 6 Full Mock 1',
              paperOrigin: 'GENERATED_MOCK',
              actionType: 'START_MOCK',
              href: '/mocks/mock-math-1',
              subjectQuestionCount: 50,
              totalQuestionCount: 125,
              durationMinutes: 150,
            },
            {
              paperId: 'bad-action',
              title: 'Injected Malicious Action',
              paperOrigin: 'GENERATED_MOCK',
              actionType: 'START_MOCK',
              href: 'https://evil.example.com/phish',
              subjectQuestionCount: 10,
              totalQuestionCount: 10,
              durationMinutes: 30,
            },
          ],
        },
        {
          priorityRank: 2,
          priorityTier: 'MEDIUM',
          subjectId: 'subj-eng',
          subjectSlug: 'english',
          subjectName: 'English',
          displayOrder: 3,
          status: 'INSUFFICIENT_DATA',
          recommendationCode: 'NO_BASELINE',
          recommendationLabel: 'No baseline yet',
          reason:
            'You have not attempted this subject yet. Complete an initial practice set or mock test to establish a performance baseline.',
          hasBaseline: false,
          evidence: null,
          availability: {
            eligiblePublishedQuestionsCount: 80,
            freshQuestionsCount: 80,
          },
          recommendedPaperActions: [
            {
              paperId: 'hist-2024',
              title: 'AISSEE 2024 Official Paper',
              paperOrigin: 'HISTORICAL_OFFICIAL',
              actionType: 'PRACTICE_PAPER',
              href: '/practice/hist-2024',
              subjectQuestionCount: 25,
              totalQuestionCount: 125,
              durationMinutes: 150,
            },
          ],
        },
        {
          priorityRank: 3,
          priorityTier: 'MEDIUM',
          subjectId: 'subj-gk',
          subjectSlug: 'general-knowledge',
          subjectName: 'General Knowledge',
          displayOrder: 4,
          status: 'INSUFFICIENT_DATA',
          recommendationCode: 'INSUFFICIENT_EVIDENCE',
          recommendationLabel: 'Insufficient data',
          reason:
            'Completed 1 attempt with 4 answered questions; at least 2 completed attempts and 5 answered questions are required before classification.',
          hasBaseline: false,
          evidence: {
            completedAttempts: 1,
            answeredQuestions: 4,
            accuracyPercentage: 50,
            scorePercentage: 50,
          },
          availability: {
            eligiblePublishedQuestionsCount: 0,
            freshQuestionsCount: 0,
          },
          recommendedPaperActions: [],
        },
        {
          priorityRank: 4,
          priorityTier: 'LOW',
          subjectId: 'subj-intel',
          subjectSlug: 'intelligence',
          subjectName: 'Intelligence',
          displayOrder: 2,
          status: 'ON_TRACK',
          recommendationCode: 'ON_TRACK',
          recommendationLabel: 'On track',
          reason: 'Accuracy (82%) and average score (80%) meet target readiness thresholds.',
          hasBaseline: true,
          evidence: {
            completedAttempts: 3,
            answeredQuestions: 30,
            accuracyPercentage: 82,
            scorePercentage: 80,
          },
          availability: {
            eligiblePublishedQuestionsCount: 60,
            freshQuestionsCount: 40,
          },
          recommendedPaperActions: [],
        },
      ],
    };

    const html = renderToStaticMarkup(
      React.createElement(StudentLearningPlanClient, { initialPlan: payload })
    );

    // Header & summary counts
    expect(html).toContain('Learning Plan');
    expect(html).toContain('Aarav Sharma');
    expect(html).toContain('Class 6');
    expect(html).toContain('AISSEE');

    // API ordering strictly preserved (Mathematics #1 -> English #2 -> GK #3 -> Intelligence #4)
    const mathIdx = html.indexOf('Mathematics');
    const engIdx = html.indexOf('English');
    const gkIdx = html.indexOf('General Knowledge');
    const intelIdx = html.indexOf('Intelligence');
    expect(mathIdx).toBeGreaterThan(-1);
    expect(engIdx).toBeGreaterThan(mathIdx);
    expect(gkIdx).toBeGreaterThan(engIdx);
    expect(intelIdx).toBeGreaterThan(gkIdx);

    // Recommendation labels, evidence, availability, and safe actions
    expect(html).toContain('Needs attention');
    expect(html).toContain('No baseline yet');
    expect(html).toContain('Insufficient data');
    expect(html).toContain('On track');
    expect(html).toContain('45%');
    expect(html).toContain('42%');
    expect(html).toContain('120');
    expect(html).toContain('90');
    expect(html).toContain('/mocks/mock-math-1');
    expect(html).toContain('/practice/hist-2024');

    // Malicious external URL filtered out; empty-practice fallback shown cleanly
    expect(html).not.toContain('https://evil.example.com/phish');
    expect(html).not.toContain('Injected Malicious Action');
    expect(html).toContain('No eligible published practice papers');

    // Never leaks sensitive / forbidden fields
    expect(html).not.toContain('correctOption');
    expect(html).not.toContain('SUPABASE_SERVICE_ROLE_KEY');
    expect(html).not.toContain('questionText');
  });

  it('renders error, retry, and session-expired states cleanly when initialPlan is null', async () => {
    const { default: StudentLearningPlanClient } = await import(
      '@/components/learning-plan/StudentLearningPlanClient'
    );

    const unavailableHtml = renderToStaticMarkup(
      React.createElement(StudentLearningPlanClient, {
        initialPlan: null,
        initialError: {
          kind: 'unavailable',
          message: 'Learning plan service is temporarily unavailable.',
        },
      })
    );
    expect(unavailableHtml).toContain('Learning Plan Unavailable');
    expect(unavailableHtml).toContain('Try Again');

    const expiredHtml = renderToStaticMarkup(
      React.createElement(StudentLearningPlanClient, {
        initialPlan: null,
        initialError: {
          kind: 'session_expired',
          message: 'Your study session has expired. Please sign in again.',
        },
      })
    );
    expect(expiredHtml).toContain('Please Sign In Again');
    expect(expiredHtml).toContain('/login');
  });
});
