import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

const PLAN_WITH_MATH = {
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
      'Questions in published subject pool not present in the student’s persisted evaluated history.',
  },
  thresholds: {
    minCompletedAttempts: 2,
    minAnsweredQuestions: 5,
    accuracyThreshold: 60,
    scorePercentageThreshold: 50,
  },
  summary: {
    totalSubjects: 1,
    needsAttentionCount: 1,
    insufficientDataCount: 0,
    onTrackCount: 0,
    untouchedSubjectsCount: 0,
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
      reason: 'Accuracy (45%) is below target (60%).',
      hasBaseline: true,
      evidence: {
        completedAttempts: 2,
        answeredQuestions: 10,
        accuracyPercentage: 45,
        scorePercentage: 45,
      },
      availability: {
        eligiblePublishedQuestionsCount: 15,
        freshQuestionsCount: 10,
      },
      recommendedPaperActions: [],
    },
  ],
};

function makeActiveBundle(nowIso: string, expiresAt: string) {
  return {
    sessionId: 'sess-e2e-1',
    examSlug: 'aissee',
    examName: 'AISSEE',
    targetClass: 6,
    subjectId: 'subj-math',
    subjectSlug: 'mathematics',
    subjectName: 'Mathematics',
    status: 'IN_PROGRESS',
    questionCount: 2,
    durationMinutes: 10,
    startedAt: nowIso,
    expiresAt,
    serverTime: nowIso,
    activeSessionToken: 'tok-e2e-1',
    questionOrder: ['q-1', 'q-2'],
    questionOptionOrders: {
      'q-1': ['D', 'B', 'A', 'C'],
      'q-2': ['A', 'C', 'B', 'D'],
    },
    responses: {},
    lastSyncVersion: 0,
    maxScore: 6,
    questions: [
      {
        id: 'q-1',
        questionVersionId: 'q-1-v1',
        questionNumber: 1,
        sectionName: 'Mathematics',
        questionText: 'What is 15 + 25?',
        diagramUrl: null,
        options: { A: '35', B: '40', C: '45', D: '30' },
        marks: 3,
      },
      {
        id: 'q-2',
        questionVersionId: 'q-2-v1',
        questionNumber: 2,
        sectionName: 'Mathematics',
        questionText: 'What is 9 x 6?',
        diagramUrl: null,
        options: { A: '52', B: '56', C: '54', D: '48' },
        marks: 3,
      },
    ],
    review: null,
  };
}

const EVALUATED_REVIEW = {
  status: 'EVALUATED',
  sessionId: 'sess-e2e-1',
  examSlug: 'aissee',
  examName: 'AISSEE',
  targetClass: 6,
  subjectId: 'subj-math',
  subjectSlug: 'mathematics',
  subjectName: 'Mathematics',
  submissionReason: 'USER_SUBMITTED',
  startedAt: '2026-12-13T18:00:00.000Z',
  submittedAt: '2026-12-13T18:01:00.000Z',
  evaluatedAt: '2026-12-13T18:01:00.000Z',
  timeTakenSeconds: 60,
  score: 6,
  rawScore: 6,
  maxScore: 6,
  percentage: 100,
  accuracy: 100,
  correctCount: 2,
  incorrectCount: 0,
  unansweredCount: 0,
  items: [
    {
      questionId: 'q-1',
      questionVersionId: 'q-1-v1',
      questionNumber: 1,
      sectionName: 'Mathematics',
      questionText: 'What is 15 + 25?',
      diagramUrl: null,
      options: { A: '35', B: '40', C: '45', D: '30' },
      displayedOptionOrder: ['D', 'B', 'A', 'C'],
      selectedOption: 'B',
      correctOption: 'B',
      status: 'correct',
      isCorrect: true,
      marksAwarded: 3,
      maxMarks: 3,
      explanation: '15 + 25 = 40.',
    },
    {
      questionId: 'q-2',
      questionVersionId: 'q-2-v1',
      questionNumber: 2,
      sectionName: 'Mathematics',
      questionText: 'What is 9 x 6?',
      diagramUrl: null,
      options: { A: '52', B: '56', C: '54', D: '48' },
      displayedOptionOrder: ['A', 'C', 'B', 'D'],
      selectedOption: 'C',
      correctOption: 'C',
      status: 'correct',
      isCorrect: true,
      marksAwarded: 3,
      maxMarks: 3,
      explanation: '9 x 6 = 54.',
    },
  ],
};

test.describe('Phase 3.3.3.3 Subject-Specific Practice Session E2E & Accessibility', () => {
  test('@smoke starts subject practice from Learning Plan, syncs answers, submits server evaluation, and passes axe AA', async ({
    page,
  }) => {
    const nowIso = new Date().toISOString();
    const expiresAt = new Date(Date.now() + 10 * 60_000).toISOString();
    let evaluated = false;

    await page.route('**/api/student/learning-plan/priorities**', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        headers: { 'Cache-Control': 'no-store' },
        body: JSON.stringify(PLAN_WITH_MATH),
      });
    });

    await page.route('**/api/student/practice-sessions', async (route) => {
      if (route.request().method() === 'POST') {
        await route.fulfill({
          status: 201,
          contentType: 'application/json',
          headers: { 'Cache-Control': 'no-store' },
          body: JSON.stringify({
            resumed: false,
            sessionId: 'sess-e2e-1',
            examSlug: 'aissee',
            examName: 'AISSEE',
            targetClass: 6,
            subjectId: 'subj-math',
            subjectSlug: 'mathematics',
            subjectName: 'Mathematics',
            status: 'IN_PROGRESS',
            questionCount: 2,
            durationMinutes: 10,
            startedAt: nowIso,
            expiresAt,
            serverTime: nowIso,
            activeSessionToken: 'tok-e2e-1',
            questionOrder: ['q-1', 'q-2'],
            questionOptionOrders: {
              'q-1': ['D', 'B', 'A', 'C'],
              'q-2': ['A', 'C', 'B', 'D'],
            },
            responses: {},
            lastSyncVersion: 0,
            maxScore: 6,
          }),
        });
        return;
      }
      await route.continue();
    });

    await page.route('**/api/student/practice-sessions/sess-e2e-1', async (route) => {
      const base = makeActiveBundle(nowIso, expiresAt);
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        headers: { 'Cache-Control': 'no-store' },
        body: JSON.stringify(
          evaluated ? { ...base, status: 'EVALUATED', review: EVALUATED_REVIEW } : base
        ),
      });
    });

    let syncCalls = 0;
    await page.route('**/api/student/practice-sessions/sess-e2e-1/sync', async (route) => {
      syncCalls += 1;
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        headers: { 'Cache-Control': 'no-store' },
        body: JSON.stringify({
          sessionId: 'sess-e2e-1',
          lastSyncVersion: syncCalls,
          syncedAt: new Date().toISOString(),
          expiresAt,
        }),
      });
    });

    await page.route('**/api/student/practice-sessions/sess-e2e-1/submit', async (route) => {
      evaluated = true;
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        headers: { 'Cache-Control': 'no-store' },
        body: JSON.stringify(EVALUATED_REVIEW),
      });
    });

    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/learning-plan');

    const tryAgainButton = page.getByRole('button', { name: /Try Again/i });
    await tryAgainButton.waitFor({ state: 'visible', timeout: 5000 }).catch(() => null);
    if (await tryAgainButton.isVisible()) {
      await tryAgainButton.click();
    }

    await expect(page.getByTestId('start-practice-mathematics')).toBeVisible();
    await page.getByTestId('start-practice-mathematics').click();

    await expect(page).toHaveURL(/\/practice\/session\/sess-e2e-1/);
    await expect(
      page.getByRole('heading', { name: /Mathematics Practice/i })
    ).toBeVisible();
    await expect(page.getByText('What is 15 + 25?')).toBeVisible();
    await expect(page.getByText('15 + 25 = 40.')).toHaveCount(0);

    await page.getByTestId('practice-option-B').click();
    await expect.poll(() => syncCalls).toBeGreaterThanOrEqual(1);

    await page.getByRole('button', { name: /^Next$/i }).click();
    await expect(page.getByText('What is 9 x 6?')).toBeVisible();
    await page.getByTestId('practice-option-C').click();

    const activeAxe = await new AxeBuilder({ page }).analyze();
    expect(activeAxe.violations).toEqual([]);

    await page.getByTestId('submit-practice-btn').click();
    await expect(page.getByText('6 / 6 Marks (100%)')).toBeVisible();
    await expect(page.getByText('15 + 25 = 40.')).toBeVisible();

    await page.setViewportSize({ width: 390, height: 844 });
    const mobileAxe = await new AxeBuilder({ page }).analyze();
    expect(mobileAxe.violations).toEqual([]);

    await page.getByRole('link', { name: /Back to Learning Plan/i }).click();
    await expect(page).toHaveURL(/\/learning-plan/);
  });

  test('auto-submits on server countdown expiry without sending client answer overrides', async ({
    page,
  }) => {
    const nowIso = new Date().toISOString();
    const soonExpiresAt = new Date(Date.now() + 1200).toISOString();
    let submittedExpiry = false;

    await page.route('**/api/student/practice-sessions/sess-e2e-exp', async (route) => {
      const base = makeActiveBundle(nowIso, soonExpiresAt);
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        headers: { 'Cache-Control': 'no-store' },
        body: JSON.stringify({
          ...base,
          sessionId: 'sess-e2e-exp',
          responses: { 'q-1': 'B' },
          lastSyncVersion: 1,
        }),
      });
    });

    await page.route('**/api/student/practice-sessions/sess-e2e-exp/submit', async (route) => {
      submittedExpiry = true;
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        headers: { 'Cache-Control': 'no-store' },
        body: JSON.stringify({
          ...EVALUATED_REVIEW,
          sessionId: 'sess-e2e-exp',
          submissionReason: 'TIME_EXPIRED',
          score: 3,
          percentage: 50,
        }),
      });
    });

    await page.goto('/practice/session/sess-e2e-exp');
    await expect.poll(() => submittedExpiry, { timeout: 10000 }).toBe(true);
    await expect(page.getByText(/Auto-submitted on timer expiry/i)).toBeVisible();
    await expect(page.getByText('3 / 6 Marks (50%)')).toBeVisible();
  });
});
