import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import QuestionCard from '@/components/exam/QuestionCard';
import SubmitModal from '@/components/exam/SubmitModal';
import TimerHeader from '@/components/exam/TimerHeader';
import type { PublicQuestion } from '@/src/application/dto/exam';

describe('Phase 3.2.4 CBT UI Components Accessibility & Canonical Review (TDD)', () => {
  const sampleQuestion: PublicQuestion = {
    id: 'q-324-1',
    paper_id: 'paper-1',
    question_number: 1,
    section: 'Mathematics',
    passage_id: null,
    question_text: 'What is $2 + 3$?',
    options: { A: '4', B: '5', C: '6', D: '7' },
    marks: 3,
    negative_marks: 1,
    diagram_url: null,
    created_at: '2026-12-13T12:00:00.000Z',
  };

  it('renders SubmitModal with accessible dialog attributes, close button label, and disabled confirm state while submitting', () => {
    const html = renderToStaticMarkup(
      React.createElement(SubmitModal, {
        isOpen: true,
        isSubmitting: true,
        onClose: () => {},
        onConfirm: () => {},
        stats: {
          answered: 5,
          unanswered: 2,
          markedForReview: 1,
          notVisited: 0,
          total: 8,
        },
      })
    );

    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-modal="true"');
    expect(html).toContain('aria-label="Close submit confirmation"');
    expect(html).toContain('disabled=""');
    expect(html).toContain('Submitting...');
  });

  it('disables QuestionCard option edits in read-only review mode and preserves canonical selection with displayed labels', () => {
    const html = renderToStaticMarkup(
      React.createElement(QuestionCard, {
        question: sampleQuestion,
        optionOrder: ['C', 'B', 'D', 'A'],
        currentIndex: 0,
        totalQuestions: 1,
        currentResponse: 'B',
        paletteStatus: 'answered',
        readOnly: true,
        onSelectOption: () => {},
        onClearResponse: () => {},
        onToggleMarkForReview: () => {},
        onPrevious: () => {},
        onNext: () => {},
        isFirstQuestion: true,
        isLastQuestion: true,
        onSubmitClick: () => {},
      })
    );

    // Canonical option B is shown as displayed slot B here with aria-pressed="true", and controls are disabled
    expect(html).toContain('aria-pressed="true"');
    expect(html).toContain('disabled=""');
    // Option A's content ('4') appears last, option C ('6') appears first at label 'A'
    expect(html.indexOf('6')).toBeLessThan(html.indexOf('4'));
  });

  it('renders TimerHeader with accessible contrast and Submit Test trigger', () => {
    const html = renderToStaticMarkup(
      React.createElement(TimerHeader, {
        paperTitle: 'AISSEE Mock 1',
        classLevel: 6,
        secondsRemaining: 90,
        onSubmitClick: () => {},
        isSubmitted: false,
      })
    );

    expect(html).toContain('00:01:30');
    expect(html).toContain('Submit Test');
    expect(html).toContain('role="timer"');
  });

  it('renders TestExamClient initializing state safely with zero answer-key or secret leaks', async () => {
    const { default: TestExamClient } = await import('@/components/exam/TestExamClient');
    const html = renderToStaticMarkup(
      React.createElement(TestExamClient, {
        initialPaper: {
          id: 'paper-324',
          exam_id: 'exam-aissee',
          title: 'AISSEE Class 6 Mock 324',
          year: 2026,
          target_class: 6,
          duration_minutes: 150,
          total_marks: 300,
          sections: ['Mathematics'],
          is_published: true,
          created_at: '2026-12-13T12:00:00.000Z',
        },
        initialQuestions: [sampleQuestion],
        initialPassages: [],
      })
    );

    expect(html).toContain('Initializing exam session...');
    expect(html).not.toContain('correct_option');
    expect(html).not.toContain('question_answer_keys');
    expect(html).not.toContain('SUPABASE_SERVICE_ROLE_KEY');
  });
});
