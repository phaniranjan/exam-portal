import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { StudentDashboardDto } from '@/src/application/dto/studentDashboard';

vi.mock('next/navigation', () => ({
  useRouter: () => ({
    push: vi.fn(),
    refresh: vi.fn(),
  }),
}));

describe('Phase 2.4 StudentDashboardClient rendering & states (TDD)', () => {
  it('renders student profile summary, active attempt recovery banner with Resume CTA, and eligible exams cleanly without leaking answer keys', async () => {
    const { default: StudentDashboardClient } = await import(
      '@/components/dashboard/StudentDashboardClient'
    );

    const dashboard: StudentDashboardDto = {
      serverTime: '2026-12-11T17:10:00.000Z',
      profile: {
        id: 'stu-1',
        displayName: 'Aarav Sharma',
        targetClass: 6,
        accountStatus: 'active',
        sessionStatus: 'active',
        sessionExpiresAt: '2026-12-11T19:00:00.000Z',
      },
      activeAttempt: {
        attemptId: 'att-1',
        paperId: 'paper-1',
        paperTitle: 'AISSEE 2024 Model Paper - Class 6',
        examName: 'AISSEE Sainik School',
        targetClass: 6,
        durationMinutes: 25,
        status: 'IN_PROGRESS',
        startedAt: '2026-12-11T17:00:00.000Z',
        expiresAt: '2026-12-11T17:25:00.000Z',
        remainingSeconds: 900,
        answeredCount: 2,
        lastSyncVersion: 3,
      },
      availableExaminations: [
        {
          id: 'paper-1',
          examId: 'exam-1',
          examSlug: 'aissee',
          examName: 'AISSEE Sainik School',
          title: 'AISSEE 2024 Model Paper - Class 6',
          year: 2024,
          targetClass: 6,
          durationMinutes: 25,
          totalMarks: 12,
          sections: ['Mathematics', 'Intelligence'],
          questionCount: 5,
          hasActiveAttempt: true,
        },
      ],
      expiredUnfinalizedCount: 0,
    };

    const html = renderToStaticMarkup(
      React.createElement(StudentDashboardClient, { initialDashboard: dashboard })
    );

    expect(html).toContain('Aarav Sharma');
    expect(html).toContain('Class 6');
    expect(html).toContain('Sign Out');
    expect(html).toContain('Resume Exam');
    expect(html).toContain('/test/paper-1');
    expect(html).toContain('15:00');
    expect(html).toContain('AISSEE 2024 Model Paper - Class 6');
    expect(html).toContain('md:grid-cols-2');
    expect(html).toContain('lg:grid-cols-3');
    expect(html).not.toContain('correct_option');
    expect(html).not.toContain('SUPABASE_SERVICE_ROLE_KEY');
  });

  it('renders age-appropriate empty states and expired/error notices cleanly', async () => {
    const { default: StudentDashboardClient } = await import(
      '@/components/dashboard/StudentDashboardClient'
    );

    const emptyDashboard: StudentDashboardDto = {
      serverTime: '2026-12-11T17:10:00.000Z',
      profile: {
        id: 'stu-2',
        displayName: 'Diya',
        targetClass: 9,
        accountStatus: 'active',
        sessionStatus: 'active',
        sessionExpiresAt: '2026-12-11T19:00:00.000Z',
      },
      activeAttempt: null,
      availableExaminations: [],
      expiredUnfinalizedCount: 1,
    };

    const emptyHtml = renderToStaticMarkup(
      React.createElement(StudentDashboardClient, { initialDashboard: emptyDashboard })
    );
    expect(emptyHtml).toContain('Diya');
    expect(emptyHtml).toContain('Class 9');
    expect(emptyHtml).toContain('No active exam in progress');
    expect(emptyHtml).toContain('No examinations are available right now');
    expect(emptyHtml).toContain('time limit');

    const errorHtml = renderToStaticMarkup(
      React.createElement(StudentDashboardClient, {
        initialDashboard: null,
        initialError: {
          kind: 'session_expired',
          message: 'Your study session has ended. Please sign in again with your username and PIN.',
        },
      })
    );
    expect(errorHtml).toContain('Your study session has ended');
    expect(errorHtml).toContain('/login');

    const forbiddenHtml = renderToStaticMarkup(
      React.createElement(StudentDashboardClient, {
        initialDashboard: null,
        initialError: {
          kind: 'forbidden',
          message: 'Your student account access is currently paused.',
        },
      })
    );
    expect(forbiddenHtml).toContain('Account Access Paused');
    expect(forbiddenHtml).toContain('account access is currently paused');
    expect(forbiddenHtml).not.toContain('Try Again');

    const networkHtml = renderToStaticMarkup(
      React.createElement(StudentDashboardClient, {
        initialDashboard: null,
        initialError: {
          kind: 'network',
          message: 'We could not reach the exam server.',
        },
      })
    );
    expect(networkHtml).toContain('Dashboard Unavailable');
    expect(networkHtml).toContain('Try Again');

    const { default: StudentLoginClient } = await import(
      '@/components/auth/StudentLoginClient'
    );
    const loginHtml = renderToStaticMarkup(
      React.createElement(StudentLoginClient, {
        notice: 'Please sign in with your username and PIN to open your dashboard.',
      })
    );
    expect(loginHtml).toContain('Student Sign In');
    expect(loginHtml).toContain('Student Username');
    expect(loginHtml).toContain('6-Digit PIN');
  });

  it('integrates unified performance KPIs, top learning priority CTA, and recent activities on the dashboard with graceful error isolation', async () => {
    const { default: StudentDashboardClient } = await import(
      '@/components/dashboard/StudentDashboardClient'
    );

    const dashboard: StudentDashboardDto = {
      serverTime: '2026-12-14T08:00:00.000Z',
      profile: {
        id: 'stu-1',
        displayName: 'Aarav Sharma',
        targetClass: 6,
        accountStatus: 'active',
        sessionStatus: 'active',
        sessionExpiresAt: '2026-12-14T11:00:00.000Z',
      },
      activeAttempt: null,
      availableExaminations: [],
      expiredUnfinalizedCount: 0,
    };

    const html = renderToStaticMarkup(
      React.createElement(StudentDashboardClient, {
        initialDashboard: dashboard,
        initialSubjectAnalyticsError: 'Subject analytics unavailable',
        initialUnifiedAnalyticsError: 'Unified performance unavailable',
        initialLearningPlanError: 'Learning plan unavailable',
      })
    );

    expect(html).toContain('Performance &amp; Learning Overview');
    expect(html).toContain('Unified performance unavailable');
    expect(html).toContain('Learning plan unavailable');
    expect(html).toContain('Available Examinations');
    expect(html).toContain('/learning-plan');
  });
});
