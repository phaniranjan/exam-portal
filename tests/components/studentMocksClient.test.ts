import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { StudentMocksListDto } from '@/src/application/dto/studentMocks';

vi.mock('next/navigation', () => ({
  useRouter: () => ({
    push: vi.fn(),
    replace: vi.fn(),
    refresh: vi.fn(),
  }),
}));

function makeMocksPayload(): StudentMocksListDto {
  return {
    serverTime: '2026-12-13T12:00:00.000Z',
    profile: {
      id: 'stu-1',
      displayName: 'Aarav Sharma',
      targetClass: 6,
      accountStatus: 'active',
      sessionStatus: 'active',
      sessionExpiresAt: '2026-12-13T16:00:00.000Z',
    },
    filters: {
      examSlug: null,
      targetClass: 6,
      languageCode: null,
      attemptState: null,
      searchQuery: null,
    },
    summary: {
      totalAvailable: 3,
      inProgressCount: 1,
      completedCount: 1,
      notStartedCount: 1,
    },
    mocks: [
      {
        id: 'mock-not-started',
        examId: 'exam-aissee',
        examSlug: 'aissee',
        examName: 'AISSEE',
        title: 'AISSEE Class 6 Full Mock 1',
        year: 2026,
        targetClass: 6,
        durationMinutes: 150,
        totalMarks: 300,
        sections: ['Mathematics', 'Intelligence', 'Language'],
        questionCount: 125,
        languageCode: 'en',
        shuffleQuestions: true,
        shuffleOptions: true,
        negativeMarkingEnabled: false,
        publishedAt: '2026-12-12T10:00:00.000Z',
        attemptState: 'not_started',
        activeAttempt: null,
        completedAttemptCount: 0,
        latestResult: null,
        bestPercentage: null,
      },
      {
        id: 'mock-in-progress',
        examId: 'exam-jnvst',
        examSlug: 'jnvst',
        examName: 'JNVST',
        title: 'JNVST Class 6 Mock Hindi',
        year: 2026,
        targetClass: 6,
        durationMinutes: 120,
        totalMarks: 100,
        sections: ['Mental Ability', 'Arithmetic'],
        questionCount: 80,
        languageCode: 'hi',
        shuffleQuestions: true,
        shuffleOptions: false,
        negativeMarkingEnabled: false,
        publishedAt: '2026-12-11T10:00:00.000Z',
        attemptState: 'in_progress',
        activeAttempt: {
          attemptId: 'att-active-1',
          startedAt: '2026-12-13T11:30:00.000Z',
          expiresAt: '2026-12-13T12:15:00.000Z',
          remainingSeconds: 900,
          answeredCount: 2,
          lastSyncVersion: 3,
        },
        completedAttemptCount: 0,
        latestResult: null,
        bestPercentage: null,
      },
      {
        id: 'mock-completed',
        examId: 'exam-aissee',
        examSlug: 'aissee',
        examName: 'AISSEE',
        title: 'AISSEE Class 6 Full Mock 2',
        year: 2026,
        targetClass: 6,
        durationMinutes: 150,
        totalMarks: 300,
        sections: ['Mathematics', 'General Knowledge'],
        questionCount: 125,
        languageCode: 'bilingual_en_hi',
        shuffleQuestions: true,
        shuffleOptions: true,
        negativeMarkingEnabled: true,
        publishedAt: '2026-12-10T10:00:00.000Z',
        attemptState: 'completed',
        activeAttempt: null,
        completedAttemptCount: 2,
        latestResult: {
          attemptId: 'att-eval-latest',
          evaluationId: 'eval-2',
          totalScore: 228,
          maxScore: 300,
          percentage: 76,
          accuracy: 80,
          submittedAt: '2026-12-12T10:10:00.000Z',
          evaluatedAt: '2026-12-12T10:10:01.000Z',
        },
        bestPercentage: 92,
      },
    ],
  };
}

describe('Phase 3.2.2 StudentMocksClient UI & states (TDD)', () => {
  it('renders profile summary, filter controls, three distinct attempt states, separate best & latest scores, and responsive layout without leaks', async () => {
    const { default: StudentMocksClient } = await import(
      '@/components/mocks/StudentMocksClient'
    );

    const html = renderToStaticMarkup(
      React.createElement(StudentMocksClient, { initialData: makeMocksPayload() })
    );

    expect(html).toContain('Aarav Sharma');
    expect(html).toContain('Class 6');
    expect(html).toContain('Mock Tests');
    expect(html).toContain('/dashboard');
    expect(html).toContain('/results');
    expect(html).toContain('/bookmarks');

    // Three explicit mock states and target routes
    expect(html).toContain('Not Started');
    expect(html).toContain('Start Mock');
    expect(html).toContain('/mocks/mock-not-started');

    expect(html).toContain('In Progress');
    expect(html).toContain('15:00');
    expect(html).toContain('2 questions saved');
    expect(html).toContain('Resume Mock');
    expect(html).toContain('/mocks/mock-in-progress');

    expect(html).toContain('Completed');
    expect(html).toContain('2 attempts');
    expect(html).toContain('Best Score');
    expect(html).toContain('92%');
    expect(html).toContain('Latest Score');
    expect(html).toContain('228/300');
    expect(html).toContain('76%');
    expect(html).toContain('View Result');
    expect(html).toContain('/results/att-eval-latest');
    expect(html).toContain('Retake Mock');

    // Language labels & responsive grid classes
    expect(html).toContain('English');
    expect(html).toContain('Hindi');
    expect(html).toContain('Bilingual (EN + HI)');
    expect(html).toContain('md:grid-cols-2');
    expect(html).toContain('lg:grid-cols-3');

    // Zero secret or answer-key leakage
    expect(html).not.toContain('correct_option');
    expect(html).not.toContain('question_answer_keys');
    expect(html).not.toContain('SUPABASE_SERVICE_ROLE_KEY');
    expect(html).not.toContain('activeSessionToken');
  });

  it('renders empty filter states and auth/unavailable error states cleanly', async () => {
    const { default: StudentMocksClient } = await import(
      '@/components/mocks/StudentMocksClient'
    );

    const emptyPayload: StudentMocksListDto = {
      ...makeMocksPayload(),
      summary: {
        totalAvailable: 0,
        inProgressCount: 0,
        completedCount: 0,
        notStartedCount: 0,
      },
      mocks: [],
    };

    const emptyHtml = renderToStaticMarkup(
      React.createElement(StudentMocksClient, { initialData: emptyPayload })
    );
    expect(emptyHtml).toContain('No mock tests match your filters');

    const unavailableHtml = renderToStaticMarkup(
      React.createElement(StudentMocksClient, {
        initialData: null,
        initialError: {
          kind: 'unavailable',
          message: 'Mock service unavailable.',
        },
      })
    );
    expect(unavailableHtml).toContain('Try Again');

    const expiredHtml = renderToStaticMarkup(
      React.createElement(StudentMocksClient, {
        initialData: null,
        initialError: {
          kind: 'session_expired',
          message: 'Please sign in again.',
        },
      })
    );
    expect(expiredHtml).toContain('Sign In Again');
    expect(expiredHtml).toContain('/login');
  });
});
