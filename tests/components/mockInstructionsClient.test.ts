import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { StudentMockDetailDto } from '@/src/application/dto/studentMocks';

vi.mock('next/navigation', () => ({
  useRouter: () => ({
    push: vi.fn(),
    replace: vi.fn(),
    refresh: vi.fn(),
  }),
}));

function makeDetail(
  overrides: Partial<StudentMockDetailDto['mock']> = {}
): StudentMockDetailDto {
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
    mock: {
      id: 'mock-001',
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
      ...overrides,
    },
    instructions: {
      durationMinutes: 150,
      questionCount: 125,
      totalMarks: 300,
      sections: ['Mathematics', 'Intelligence', 'Language'],
      languageCode: 'en',
      shuffleQuestions: true,
      shuffleOptions: true,
      negativeMarkingEnabled: false,
      rules: [
        'The server timer starts immediately when you confirm and begin the mock.',
        'There is zero grace period: your last server-saved answers auto-submit when time expires.',
      ],
    },
  };
}

describe('Phase 3.2.3 MockInstructionsClient UI (TDD)', () => {
  it('renders instructions, confirmation checkbox, and Start Mock CTA without answer-key leaks', async () => {
    const { default: MockInstructionsClient } = await import(
      '@/components/mocks/MockInstructionsClient'
    );

    const html = renderToStaticMarkup(
      React.createElement(MockInstructionsClient, { initialDetail: makeDetail() })
    );

    expect(html).toContain('AISSEE Class 6 Full Mock 1');
    expect(html).toContain('Instructions &amp; Rules');
    expect(html).toContain('I have read and understood the examination instructions');
    expect(html).toContain('Start Mock');
    expect(html).toContain('150');
    expect(html).toContain('125');
    expect(html).toContain('Mathematics');
    expect(html).not.toContain('correct_option');
    expect(html).not.toContain('question_answer_keys');
    expect(html).not.toContain('SUPABASE_SERVICE_ROLE_KEY');
    expect(html).not.toContain('activeSessionToken');
  });

  it('renders Resume Mock banner cleanly when an unexpired active attempt exists and error recovery cards when missing/expired', async () => {
    const { default: MockInstructionsClient } = await import(
      '@/components/mocks/MockInstructionsClient'
    );

    const resumeHtml = renderToStaticMarkup(
      React.createElement(MockInstructionsClient, {
        initialDetail: makeDetail({
          attemptState: 'in_progress',
          activeAttempt: {
            attemptId: 'att-active-1',
            startedAt: '2026-12-13T11:30:00.000Z',
            expiresAt: '2026-12-13T12:20:00.000Z',
            remainingSeconds: 1200,
            answeredCount: 14,
            lastSyncVersion: 5,
          },
        }),
      })
    );
    expect(resumeHtml).toContain('Resume Mock');
    expect(resumeHtml).toContain('20:00');
    expect(resumeHtml).toContain('14 questions saved');

    const notFoundHtml = renderToStaticMarkup(
      React.createElement(MockInstructionsClient, {
        initialDetail: null,
        initialError: {
          kind: 'not_found',
          message: 'This mock test is no longer published or visible.',
        },
      })
    );
    expect(notFoundHtml).toContain('Mock Test Unavailable');
    expect(notFoundHtml).toContain('/mocks');
  });
});
