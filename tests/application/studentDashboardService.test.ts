import { describe, expect, it, vi } from 'vitest';
vi.mock('server-only', () => ({}));
import {
  isPaperEligibleForStudent,
  StudentDashboardService,
  type DashboardStudentContext,
  type StudentDashboardAttemptRecord,
  type StudentDashboardPaperRecord,
  type StudentDashboardRepository,
} from '@/src/application/services/studentDashboardService';
import { StudentAuthForbiddenError } from '@/src/application/services/studentAuthService';

function createStudentPrincipal(
  overrides: Partial<DashboardStudentContext['student']> = {}
): DashboardStudentContext {
  return {
    expiresAt: '2026-12-11T19:00:00.000Z',
    student: {
      id: 'stu-6',
      accountType: 'student',
      displayName: 'Aarav Sharma',
      targetClass: 6,
      accountStatus: 'active',
      roles: ['student'],
      ...overrides,
    },
  };
}

function createSamplePapers(): StudentDashboardPaperRecord[] {
  return [
    {
      id: 'paper-class6-pub',
      examId: 'exam-aissee',
      examSlug: 'aissee',
      examName: 'AISSEE Sainik School',
      title: 'AISSEE 2024 Model Paper - Class 6',
      year: 2024,
      targetClass: 6,
      durationMinutes: 25,
      totalMarks: 12,
      sections: ['Mathematics', 'Intelligence', 'Language'],
      isPublished: true,
      questionCount: 5,
    },
    {
      id: 'paper-class9-pub',
      examId: 'exam-aissee',
      examSlug: 'aissee',
      examName: 'AISSEE Sainik School',
      title: 'AISSEE 2024 Model Paper - Class 9',
      year: 2024,
      targetClass: 9,
      durationMinutes: 150,
      totalMarks: 400,
      sections: ['Mathematics', 'Science', 'English'],
      isPublished: true,
      questionCount: 150,
    },
    {
      id: 'paper-class6-unpub',
      examId: 'exam-aissee',
      examSlug: 'aissee',
      examName: 'AISSEE Sainik School',
      title: 'AISSEE Draft Class 6 Paper',
      year: 2025,
      targetClass: 6,
      durationMinutes: 150,
      totalMarks: 300,
      sections: ['Mathematics'],
      isPublished: false,
      questionCount: 125,
    },
    {
      id: 'paper-class6-empty',
      examId: 'exam-jnvst',
      examSlug: 'jnvst',
      examName: 'JNVST Navodaya',
      title: 'Empty Placeholder Paper',
      year: 2024,
      targetClass: 6,
      durationMinutes: 120,
      totalMarks: 100,
      sections: ['Mental Ability'],
      isPublished: true,
      questionCount: 0,
    },
  ];
}

describe('Phase 2.4 StudentDashboardService (TDD)', () => {
  it('filters published + question-backed + class-eligible examinations cleanly', async () => {
    const papers = createSamplePapers();
    const repo: StudentDashboardRepository = {
      async listPublishedPapersWithExams() {
        return papers;
      },
      async listInProgressAttemptsForStudent() {
        return [];
      },
    };
    const service = new StudentDashboardService(repo, () => '2026-12-11T17:10:00.000Z');

    // Class 6 student sees ONLY published Class 6 paper with questions
    const dash6 = await service.getDashboard(createStudentPrincipal({ targetClass: 6 }));
    expect(dash6.availableExaminations.map((p) => p.id)).toEqual(['paper-class6-pub']);
    expect(dash6.activeAttempt).toBeNull();
    expect(dash6.profile.displayName).toBe('Aarav Sharma');
    expect(dash6.profile.targetClass).toBe(6);

    // Class 9 student sees ONLY published Class 9 paper
    const dash9 = await service.getDashboard(
      createStudentPrincipal({ id: 'stu-9', targetClass: 9 })
    );
    expect(dash9.availableExaminations.map((p) => p.id)).toEqual(['paper-class9-pub']);

    // Unassigned targetClass (null) sees all published question-backed papers
    const dashAny = await service.getDashboard(
      createStudentPrincipal({ id: 'stu-any', targetClass: null })
    );
    expect(dashAny.availableExaminations.map((p) => p.id)).toEqual([
      'paper-class6-pub',
      'paper-class9-pub',
    ]);

    expect(isPaperEligibleForStudent(papers[0]!, 6)).toBe(true);
    expect(isPaperEligibleForStudent(papers[1]!, 6)).toBe(false);
    expect(isPaperEligibleForStudent(papers[2]!, 6)).toBe(false);
    expect(isPaperEligibleForStudent(papers[3]!, 6)).toBe(false);
  });

  it('recovers non-expired active attempt for the student, computes remainingSeconds, and isolates other students/expired attempts', async () => {
    const papers = createSamplePapers();
    const attempts: StudentDashboardAttemptRecord[] = [
      {
        id: 'att-expired',
        userId: 'stu-6',
        paperId: 'paper-class6-pub',
        status: 'IN_PROGRESS',
        startedAt: '2026-12-11T16:30:00.000Z',
        expiresAt: '2026-12-11T16:55:00.000Z',
        responses: { q1: 'A' },
        lastSyncVersion: 2,
      },
      {
        id: 'att-other-student',
        userId: 'stu-OTHER',
        paperId: 'paper-class6-pub',
        status: 'IN_PROGRESS',
        startedAt: '2026-12-11T17:05:00.000Z',
        expiresAt: '2026-12-11T17:30:00.000Z',
        responses: { q1: 'B' },
        lastSyncVersion: 1,
      },
      {
        id: 'att-live-6',
        userId: 'stu-6',
        paperId: 'paper-class6-pub',
        status: 'IN_PROGRESS',
        startedAt: '2026-12-11T17:00:00.000Z',
        expiresAt: '2026-12-11T17:25:00.000Z',
        responses: { q1: 'A', q2: 'C' },
        lastSyncVersion: 3,
      },
    ];

    const repo: StudentDashboardRepository = {
      async listPublishedPapersWithExams() {
        return papers;
      },
      async listInProgressAttemptsForStudent() {
        return attempts;
      },
    };
    const service = new StudentDashboardService(repo, () => '2026-12-11T17:10:00.000Z');

    const dash = await service.getDashboard(createStudentPrincipal({ id: 'stu-6', targetClass: 6 }));
    expect(dash.expiredUnfinalizedCount).toBe(1);
    expect(dash.activeAttempt).toEqual({
      attemptId: 'att-live-6',
      paperId: 'paper-class6-pub',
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
    });
    expect(dash.availableExaminations[0]?.hasActiveAttempt).toBe(true);
    expect(JSON.stringify(dash)).not.toContain('att-other-student');

    // Once server clock reaches expiresAt (now >= expiresAt), attempt is no longer active/resumable
    const expiredService = new StudentDashboardService(
      repo,
      () => '2026-12-11T17:25:00.000Z'
    );
    const expiredDash = await expiredService.getDashboard(
      createStudentPrincipal({ id: 'stu-6', targetClass: 6 })
    );
    expect(expiredDash.activeAttempt).toBeNull();
    expect(expiredDash.expiredUnfinalizedCount).toBe(2);
    expect(expiredDash.availableExaminations[0]?.hasActiveAttempt).toBe(false);
  });

  it('rejects non-student or inactive principals before returning dashboard data', async () => {
    const repo: StudentDashboardRepository = {
      async listPublishedPapersWithExams() {
        return createSamplePapers();
      },
      async listInProgressAttemptsForStudent() {
        return [];
      },
    };
    const service = new StudentDashboardService(repo);

    await expect(
      service.getDashboard(createStudentPrincipal({ accountStatus: 'deactivated' }))
    ).rejects.toThrow(StudentAuthForbiddenError);

    await expect(
      service.getDashboard(createStudentPrincipal({ roles: ['guardian'] }))
    ).rejects.toThrow(StudentAuthForbiddenError);
  });
});
