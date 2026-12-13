import { describe, expect, it, vi } from 'vitest';
vi.mock('server-only', () => ({}));
import type { StudentPrincipalDto } from '@/src/application/dto/studentAuth';
import {
  StudentAuthForbiddenError,
} from '@/src/application/services/studentAuthService';
import {
  InvalidStudentMockFilterError,
  StudentMocksService,
  type PublishedGeneratedMockRecord,
  type StudentMockAttemptSummaryRecord,
  type StudentMockEvaluationSummaryRecord,
  type StudentMocksRepository,
} from '@/src/application/services/studentMocksService';

function makeStudent(overrides: Partial<StudentPrincipalDto> = {}): StudentPrincipalDto {
  return {
    id: 'stu-c6-1',
    accountType: 'student',
    displayName: 'Aarav',
    targetClass: 6,
    accountStatus: 'active',
    roles: ['student'],
    ...overrides,
  };
}

function makeMockCatalog(): PublishedGeneratedMockRecord[] {
  return [
    {
      id: 'mock-c6-en',
      examId: 'exam-aissee',
      examSlug: 'aissee',
      examName: 'AISSEE',
      title: 'AISSEE Class 6 Full Mock 1',
      year: 2026,
      targetClass: 6,
      durationMinutes: 150,
      totalMarks: 300,
      sections: ['Mathematics', 'Intelligence', 'Language', 'General Knowledge'],
      languageCode: 'en',
      shuffleQuestions: true,
      shuffleOptions: true,
      negativeMarkingEnabled: false,
      paperOrigin: 'GENERATED_MOCK',
      isPublished: true,
      isStudentVisible: true,
      publishedAt: '2026-12-12T10:00:00.000Z',
      questionCount: 125,
    },
    {
      id: 'mock-c6-hi',
      examId: 'exam-jnvst',
      examSlug: 'jnvst',
      examName: 'JNVST',
      title: 'JNVST Class 6 Practice Mock Hindi',
      year: 2026,
      targetClass: 6,
      durationMinutes: 120,
      totalMarks: 100,
      sections: ['Mental Ability', 'Arithmetic', 'Language'],
      languageCode: 'hi',
      shuffleQuestions: true,
      shuffleOptions: false,
      negativeMarkingEnabled: false,
      paperOrigin: 'GENERATED_MOCK',
      isPublished: true,
      isStudentVisible: true,
      publishedAt: '2026-12-11T10:00:00.000Z',
      questionCount: 80,
    },
    {
      id: 'mock-c9-en',
      examId: 'exam-aissee',
      examSlug: 'aissee',
      examName: 'AISSEE',
      title: 'AISSEE Class 9 Full Mock 1',
      year: 2026,
      targetClass: 9,
      durationMinutes: 180,
      totalMarks: 400,
      sections: ['Mathematics', 'Science', 'English'],
      languageCode: 'en',
      shuffleQuestions: true,
      shuffleOptions: true,
      negativeMarkingEnabled: true,
      paperOrigin: 'GENERATED_MOCK',
      isPublished: true,
      isStudentVisible: true,
      publishedAt: '2026-12-12T09:00:00.000Z',
      questionCount: 150,
    },
    {
      id: 'mock-c6-hidden',
      examId: 'exam-aissee',
      examSlug: 'aissee',
      examName: 'AISSEE',
      title: 'AISSEE Class 6 Hidden Mock',
      year: 2026,
      targetClass: 6,
      durationMinutes: 150,
      totalMarks: 300,
      sections: ['Mathematics'],
      languageCode: 'en',
      shuffleQuestions: true,
      shuffleOptions: true,
      negativeMarkingEnabled: false,
      paperOrigin: 'GENERATED_MOCK',
      isPublished: true,
      isStudentVisible: false,
      publishedAt: '2026-12-10T10:00:00.000Z',
      questionCount: 125,
    },
    {
      id: 'mock-c6-draft',
      examId: 'exam-aissee',
      examSlug: 'aissee',
      examName: 'AISSEE',
      title: 'AISSEE Class 6 Draft Mock',
      year: 2026,
      targetClass: 6,
      durationMinutes: 150,
      totalMarks: 300,
      sections: ['Mathematics'],
      languageCode: 'en',
      shuffleQuestions: true,
      shuffleOptions: true,
      negativeMarkingEnabled: false,
      paperOrigin: 'GENERATED_MOCK',
      isPublished: false,
      isStudentVisible: true,
      publishedAt: null,
      questionCount: 125,
    },
    {
      id: 'mock-c6-zero-q',
      examId: 'exam-aissee',
      examSlug: 'aissee',
      examName: 'AISSEE',
      title: 'AISSEE Class 6 Empty Mock',
      year: 2026,
      targetClass: 6,
      durationMinutes: 150,
      totalMarks: 300,
      sections: ['Mathematics'],
      languageCode: 'en',
      shuffleQuestions: false,
      shuffleOptions: false,
      negativeMarkingEnabled: false,
      paperOrigin: 'GENERATED_MOCK',
      isPublished: true,
      isStudentVisible: true,
      publishedAt: '2026-12-10T10:00:00.000Z',
      questionCount: 0,
    },
    {
      id: 'hist-c6-official',
      examId: 'exam-aissee',
      examSlug: 'aissee',
      examName: 'AISSEE',
      title: 'AISSEE 2024 Official Historical Paper',
      year: 2024,
      targetClass: 6,
      durationMinutes: 150,
      totalMarks: 300,
      sections: ['Mathematics'],
      languageCode: 'en',
      shuffleQuestions: false,
      shuffleOptions: false,
      negativeMarkingEnabled: false,
      paperOrigin: 'HISTORICAL_OFFICIAL',
      isPublished: true,
      isStudentVisible: true,
      publishedAt: '2026-12-01T10:00:00.000Z',
      questionCount: 125,
    },
  ];
}

function createRepo(
  attempts: StudentMockAttemptSummaryRecord[] = [],
  evaluations: StudentMockEvaluationSummaryRecord[] = []
): StudentMocksRepository {
  const catalog = makeMockCatalog();
  return {
    listPublishedGeneratedMocks: async () => [...catalog],
    listStudentAttemptsForPapers: async (_studentUserId, paperIds) =>
      attempts.filter((a) => paperIds.includes(a.paperId)),
    listCurrentEvaluationsForAttempts: async (attemptIds) =>
      evaluations.filter((e) => attemptIds.includes(e.attemptId)),
  };
}

describe('Phase 3.2.1 StudentMocksService (TDD)', () => {
  it('filters strictly to published student-visible GENERATED_MOCK papers for student targetClass', async () => {
    const service = new StudentMocksService(
      createRepo(),
      () => '2026-12-13T12:00:00.000Z'
    );

    const dto = await service.listMocks({
      expiresAt: '2026-12-13T14:00:00.000Z',
      student: makeStudent({ targetClass: 6 }),
    });

    expect(dto.mocks.map((m) => m.id)).toEqual(['mock-c6-en', 'mock-c6-hi']);
    expect(dto.summary).toEqual({
      totalAvailable: 2,
      inProgressCount: 0,
      completedCount: 0,
      notStartedCount: 2,
    });
  });

  it('correlates unexpired in-progress and persisted evaluated attempts and excludes expired active attempts at now >= expiresAt', async () => {
    const attempts: StudentMockAttemptSummaryRecord[] = [
      // Unexpired in-progress on mock-c6-en
      {
        id: 'att-active',
        userId: 'stu-c6-1',
        paperId: 'mock-c6-en',
        status: 'IN_PROGRESS',
        startedAt: '2026-12-13T11:30:00.000Z',
        expiresAt: '2026-12-13T13:00:00.000Z',
        submittedAt: null,
        evaluatedAt: null,
        responses: { q1: 'A', q2: 'C' },
        lastSyncVersion: 3,
      },
      // Exact-deadline expired in-progress on mock-c6-hi (now === expiresAt -> expired, not resumable)
      {
        id: 'att-expired-exact',
        userId: 'stu-c6-1',
        paperId: 'mock-c6-hi',
        status: 'IN_PROGRESS',
        startedAt: '2026-12-13T10:00:00.000Z',
        expiresAt: '2026-12-13T12:00:00.000Z',
        submittedAt: null,
        evaluatedAt: null,
        responses: { q1: 'B' },
        lastSyncVersion: 1,
      },
      // Prior evaluated attempt on mock-c6-hi
      {
        id: 'att-eval-1',
        userId: 'stu-c6-1',
        paperId: 'mock-c6-hi',
        status: 'EVALUATED',
        startedAt: '2026-12-12T08:00:00.000Z',
        expiresAt: '2026-12-12T10:00:00.000Z',
        submittedAt: '2026-12-12T09:40:00.000Z',
        evaluatedAt: '2026-12-12T09:40:01.000Z',
        responses: { q1: 'A' },
        lastSyncVersion: 4,
      },
      // Another student's attempt injected by buggy repository -> must be ignored safely
      {
        id: 'att-other-student',
        userId: 'stu-other',
        paperId: 'mock-c6-hi',
        status: 'IN_PROGRESS',
        startedAt: '2026-12-13T11:50:00.000Z',
        expiresAt: '2026-12-13T13:50:00.000Z',
        submittedAt: null,
        evaluatedAt: null,
        responses: { q1: 'D' },
        lastSyncVersion: 2,
      },
    ];

    const evaluations: StudentMockEvaluationSummaryRecord[] = [
      {
        id: 'eval-1',
        attemptId: 'att-eval-1',
        totalScore: 84,
        maxScore: 100,
        percentage: 84,
        accuracy: 90,
        evaluatedAt: '2026-12-12T09:40:01.000Z',
      },
    ];

    const service = new StudentMocksService(
      createRepo(attempts, evaluations),
      () => '2026-12-13T12:00:00.000Z'
    );

    const dto = await service.listMocks({
      expiresAt: '2026-12-13T14:00:00.000Z',
      student: makeStudent(),
    });

    expect(dto.summary).toEqual({
      totalAvailable: 2,
      inProgressCount: 1,
      completedCount: 1,
      notStartedCount: 0,
    });

    const activeMock = dto.mocks.find((m) => m.id === 'mock-c6-en');
    expect(activeMock?.attemptState).toBe('in_progress');
    expect(activeMock?.activeAttempt).toEqual({
      attemptId: 'att-active',
      startedAt: '2026-12-13T11:30:00.000Z',
      expiresAt: '2026-12-13T13:00:00.000Z',
      remainingSeconds: 3600,
      answeredCount: 2,
      lastSyncVersion: 3,
    });

    const completedMock = dto.mocks.find((m) => m.id === 'mock-c6-hi');
    expect(completedMock?.attemptState).toBe('completed');
    expect(completedMock?.activeAttempt).toBeNull();
    expect(completedMock?.completedAttemptCount).toBe(1);
    expect(completedMock?.bestPercentage).toBe(84);
    expect(completedMock?.latestResult).toEqual({
      attemptId: 'att-eval-1',
      evaluationId: 'eval-1',
      totalScore: 84,
      maxScore: 100,
      percentage: 84,
      accuracy: 90,
      submittedAt: '2026-12-12T09:40:00.000Z',
      evaluatedAt: '2026-12-12T09:40:01.000Z',
    });
  });

  it('supports examSlug, languageCode, attemptState, and search filters while rejecting cross-class filter escalation and non-student callers', async () => {
    const service = new StudentMocksService(
      createRepo(),
      () => '2026-12-13T12:00:00.000Z'
    );

    const filtered = await service.listMocks({
      expiresAt: '2026-12-13T14:00:00.000Z',
      student: makeStudent({ targetClass: 6 }),
      filters: {
        examSlug: 'jnvst',
        languageCode: 'hi',
        attemptState: 'not_started',
      },
    });
    expect(filtered.mocks.map((m) => m.id)).toEqual(['mock-c6-hi']);
    expect(filtered.summary.totalAvailable).toBe(2);

    await expect(
      service.listMocks({
        expiresAt: '2026-12-13T14:00:00.000Z',
        student: makeStudent({ targetClass: 6 }),
        filters: { targetClass: 9 },
      })
    ).rejects.toBeInstanceOf(StudentAuthForbiddenError);

    await expect(
      service.listMocks({
        expiresAt: '2026-12-13T14:00:00.000Z',
        student: makeStudent(),
        filters: { attemptState: 'bogus' as never },
      })
    ).rejects.toBeInstanceOf(InvalidStudentMockFilterError);

    await expect(
      service.listMocks({
        expiresAt: '2026-12-13T14:00:00.000Z',
        student: makeStudent({ accountType: 'guardian' as never, roles: ['guardian' as never] }),
      })
    ).rejects.toBeInstanceOf(StudentAuthForbiddenError);
  });

  it('computes bestPercentage and latestResult independently across multiple evaluated attempts and keeps expired-only IN_PROGRESS non-resumable', async () => {
    const attempts: StudentMockAttemptSummaryRecord[] = [
      // Older highest-scoring attempt on mock-c6-en
      {
        id: 'att-eval-older-best',
        userId: 'stu-c6-1',
        paperId: 'mock-c6-en',
        status: 'EVALUATED',
        startedAt: '2026-12-11T08:00:00.000Z',
        expiresAt: '2026-12-11T10:30:00.000Z',
        submittedAt: '2026-12-11T10:15:00.000Z',
        evaluatedAt: '2026-12-11T10:15:01.000Z',
        responses: { q1: 'A' },
        lastSyncVersion: 5,
      },
      // Newer lower-scoring attempt on mock-c6-en
      {
        id: 'att-eval-newer-lower',
        userId: 'stu-c6-1',
        paperId: 'mock-c6-en',
        status: 'EVALUATED',
        startedAt: '2026-12-12T08:00:00.000Z',
        expiresAt: '2026-12-12T10:30:00.000Z',
        submittedAt: '2026-12-12T10:10:00.000Z',
        evaluatedAt: '2026-12-12T10:10:01.000Z',
        responses: { q1: 'B' },
        lastSyncVersion: 4,
      },
      // Expired-only IN_PROGRESS attempt on mock-c6-hi -> not resumable
      {
        id: 'att-c6-hi-expired',
        userId: 'stu-c6-1',
        paperId: 'mock-c6-hi',
        status: 'IN_PROGRESS',
        startedAt: '2026-12-13T09:00:00.000Z',
        expiresAt: '2026-12-13T11:00:00.000Z',
        submittedAt: null,
        evaluatedAt: null,
        responses: { q1: 'A' },
        lastSyncVersion: 1,
      },
    ];

    const evaluations: StudentMockEvaluationSummaryRecord[] = [
      {
        id: 'eval-best',
        attemptId: 'att-eval-older-best',
        totalScore: 276,
        maxScore: 300,
        percentage: 92,
        accuracy: 94,
        evaluatedAt: '2026-12-11T10:15:01.000Z',
      },
      {
        id: 'eval-latest',
        attemptId: 'att-eval-newer-lower',
        totalScore: 228,
        maxScore: 300,
        percentage: 76,
        accuracy: 80,
        evaluatedAt: '2026-12-12T10:10:01.000Z',
      },
    ];

    const service = new StudentMocksService(
      createRepo(attempts, evaluations),
      () => '2026-12-13T12:00:00.000Z'
    );

    const dto = await service.listMocks({
      expiresAt: '2026-12-13T14:00:00.000Z',
      student: makeStudent(),
    });

    const multiAttemptMock = dto.mocks.find((m) => m.id === 'mock-c6-en');
    expect(multiAttemptMock?.attemptState).toBe('completed');
    expect(multiAttemptMock?.completedAttemptCount).toBe(2);
    expect(multiAttemptMock?.bestPercentage).toBe(92);
    expect(multiAttemptMock?.latestResult).toEqual({
      attemptId: 'att-eval-newer-lower',
      evaluationId: 'eval-latest',
      totalScore: 228,
      maxScore: 300,
      percentage: 76,
      accuracy: 80,
      submittedAt: '2026-12-12T10:10:00.000Z',
      evaluatedAt: '2026-12-12T10:10:01.000Z',
    });

    const expiredOnlyMock = dto.mocks.find((m) => m.id === 'mock-c6-hi');
    expect(expiredOnlyMock?.activeAttempt).toBeNull();
    expect(expiredOnlyMock?.attemptState).toBe('not_started');
    expect(expiredOnlyMock?.completedAttemptCount).toBe(0);
  });
});
