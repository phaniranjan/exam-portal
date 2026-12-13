import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { PracticeSessionBundleDto } from '@/src/application/dto/studentPracticeSessions';

vi.mock('next/navigation', () => ({
  useRouter: () => ({
    push: vi.fn(),
    replace: vi.fn(),
    refresh: vi.fn(),
  }),
}));

describe('Phase 3.3.3.3 SubjectPracticeSessionClient (TDD)', () => {
  it('renders active practice questions in frozen order with zero answer keys before evaluation', async () => {
    const { default: SubjectPracticeSessionClient } = await import(
      '@/components/practice/SubjectPracticeSessionClient'
    );

    const activeBundle: PracticeSessionBundleDto = {
      sessionId: 'sess-1',
      examSlug: 'aissee',
      examName: 'AISSEE',
      targetClass: 6,
      subjectId: 'subj-math',
      subjectSlug: 'mathematics',
      subjectName: 'Mathematics',
      status: 'IN_PROGRESS',
      questionCount: 1,
      durationMinutes: 10,
      startedAt: '2026-12-13T18:00:00.000Z',
      expiresAt: '2026-12-13T18:10:00.000Z',
      serverTime: '2026-12-13T18:01:00.000Z',
      activeSessionToken: 'tok-active-1',
      questionOrder: ['q-1'],
      questionOptionOrders: {
        'q-1': ['D', 'B', 'A', 'C'],
      },
      responses: {},
      lastSyncVersion: 0,
      maxScore: 3,
      questions: [
        {
          id: 'q-1',
          questionVersionId: 'q-1-v1',
          questionNumber: 1,
          sectionName: 'Mathematics',
          questionText: 'What is 8 multiplied by 7?',
          diagramUrl: null,
          options: {
            A: 'Option-Alpha-48',
            B: 'Option-Bravo-56',
            C: 'Option-Charlie-54',
            D: 'Option-Delta-64',
          },
          marks: 3,
        },
      ],
      review: null,
    };

    const html = renderToStaticMarkup(
      React.createElement(SubjectPracticeSessionClient, {
        sessionId: 'sess-1',
        initialBundle: activeBundle,
      })
    );

    expect(html).toContain('Mathematics Practice');
    expect(html).toContain('What is 8 multiplied by 7?');
    expect(html).toContain('09:00');
    expect(html).toContain('Submit Practice');

    // Options rendered according to frozen option order D -> B -> A -> C
    const idxD = html.indexOf('Option-Delta-64');
    const idxB = html.indexOf('Option-Bravo-56');
    const idxA = html.indexOf('Option-Alpha-48');
    const idxC = html.indexOf('Option-Charlie-54');
    expect(idxD).toBeGreaterThan(-1);
    expect(idxD).toBeLessThan(idxB);
    expect(idxB).toBeLessThan(idxA);
    expect(idxA).toBeLessThan(idxC);

    expect(html).not.toContain('Correct Answer');
    expect(html).not.toContain('Explanation');
  });

  it('renders evaluated score breakdown and explanations with link back to /learning-plan', async () => {
    const { default: SubjectPracticeSessionClient } = await import(
      '@/components/practice/SubjectPracticeSessionClient'
    );

    const evaluatedBundle: PracticeSessionBundleDto = {
      sessionId: 'sess-1',
      examSlug: 'aissee',
      examName: 'AISSEE',
      targetClass: 6,
      subjectId: 'subj-math',
      subjectSlug: 'mathematics',
      subjectName: 'Mathematics',
      status: 'EVALUATED',
      questionCount: 1,
      durationMinutes: 10,
      startedAt: '2026-12-13T18:00:00.000Z',
      expiresAt: '2026-12-13T18:10:00.000Z',
      serverTime: '2026-12-13T18:02:00.000Z',
      activeSessionToken: null,
      questionOrder: ['q-1'],
      questionOptionOrders: { 'q-1': ['D', 'B', 'A', 'C'] },
      responses: { 'q-1': 'B' },
      lastSyncVersion: 1,
      maxScore: 3,
      questions: [
        {
          id: 'q-1',
          questionVersionId: 'q-1-v1',
          questionNumber: 1,
          sectionName: 'Mathematics',
          questionText: 'What is 8 multiplied by 7?',
          diagramUrl: null,
          options: { A: '48', B: '56', C: '54', D: '64' },
          marks: 3,
        },
      ],
      review: {
        status: 'EVALUATED',
        sessionId: 'sess-1',
        examSlug: 'aissee',
        examName: 'AISSEE',
        targetClass: 6,
        subjectId: 'subj-math',
        subjectSlug: 'mathematics',
        subjectName: 'Mathematics',
        submissionReason: 'USER_SUBMITTED',
        startedAt: '2026-12-13T18:00:00.000Z',
        submittedAt: '2026-12-13T18:02:00.000Z',
        evaluatedAt: '2026-12-13T18:02:00.000Z',
        timeTakenSeconds: 120,
        score: 3,
        rawScore: 3,
        maxScore: 3,
        percentage: 100,
        accuracy: 100,
        correctCount: 1,
        incorrectCount: 0,
        unansweredCount: 0,
        items: [
          {
            questionId: 'q-1',
            questionVersionId: 'q-1-v1',
            questionNumber: 1,
            sectionName: 'Mathematics',
            questionText: 'What is 8 multiplied by 7?',
            diagramUrl: null,
            options: { A: '48', B: '56', C: '54', D: '64' },
            displayedOptionOrder: ['D', 'B', 'A', 'C'],
            selectedOption: 'B',
            correctOption: 'B',
            status: 'correct',
            isCorrect: true,
            marksAwarded: 3,
            maxMarks: 3,
            explanation: '8 times 7 equals 56.',
          },
        ],
      },
    };

    const html = renderToStaticMarkup(
      React.createElement(SubjectPracticeSessionClient, {
        sessionId: 'sess-1',
        initialBundle: evaluatedBundle,
      })
    );

    expect(html).toContain('3 / 3 Marks (100%)');
    expect(html).toContain('8 times 7 equals 56.');
    expect(html).toContain('href="/learning-plan"');
  });
});
