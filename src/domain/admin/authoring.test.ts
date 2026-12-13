import { describe, expect, it } from 'vitest';
import {
  AdminConflictError,
  AdminForbiddenError,
  assertQuestionVersionEditableForNewRevision,
  assertStaffCapability,
  computeNextQuestionVersionNumber,
  InvalidAdminInputError,
  InvalidLifecycleTransitionError,
  validateAndNormalizeQuestionContent,
  type AdminPrincipal,
  type QuestionVersionRecord,
} from '@/src/domain/admin';

function makeStaff(roles: AdminPrincipal['roles']): AdminPrincipal {
  return {
    id: 'staff-1',
    accountType: 'staff',
    accountStatus: 'active',
    displayName: 'Staff User',
    email: 'staff@example.org',
    roles,
  };
}

function makeVersion(overrides: Partial<QuestionVersionRecord> = {}): QuestionVersionRecord {
  return {
    id: 'qv-1',
    questionId: 'q-1',
    versionNumber: 1,
    examId: 'exam-aissee',
    examSlug: 'aissee',
    examName: 'AISSEE',
    targetClass: 6,
    subjectId: 'subj-1',
    subjectName: 'Mathematics',
    sectionId: 'sec-1',
    sectionName: 'Mathematics',
    topicLabel: 'Fractions',
    difficulty: 'medium',
    questionType: 'single_choice',
    originSource: 'MANUAL_AUTHORED',
    aiConfidenceScore: null,
    lifecycleStatus: 'published',
    questionText: 'What is $1/2 + 1/4$?',
    options: { A: '3/4', B: '1/2', C: '1/4', D: '1' },
    diagramUrl: null,
    originYear: 2024,
    preparedBy: 'staff-cm-1',
    reviewedBy: 'staff-rev-1',
    approvedBy: 'staff-rev-1',
    publishedBy: 'staff-rev-1',
    reviewNotes: null,
    submittedForReviewAt: '2026-12-12T06:00:00.000Z',
    approvedAt: '2026-12-12T07:00:00.000Z',
    publishedAt: '2026-12-12T07:30:00.000Z',
    retiredAt: null,
    createdAt: '2026-12-12T05:00:00.000Z',
    updatedAt: '2026-12-12T07:30:00.000Z',
    ...overrides,
  };
}

describe('Phase 2.8 Question Authoring & Versioning Domain (TDD)', () => {
  it('enforces author_questions capability strictly for admin and content_manager', () => {
    expect(() => assertStaffCapability(makeStaff(['admin']), 'author_questions')).not.toThrow();
    expect(() =>
      assertStaffCapability(makeStaff(['content_manager']), 'author_questions')
    ).not.toThrow();
    expect(() =>
      assertStaffCapability(makeStaff(['reviewer']), 'author_questions')
    ).toThrow(AdminForbiddenError);
  });

  it('validates single-choice options, correctOption mapping, marks, and safe diagram URLs', () => {
    const valid = validateAndNormalizeQuestionContent({
      examId: 'exam-aissee',
      targetClass: 6,
      subjectId: 'subj-1',
      sectionId: 'sec-1',
      topicLabel: '  Fractions  ',
      difficulty: 'medium',
      questionText: '  Find the value of $3/4 + 1/8$.  ',
      options: { A: '7/8', B: '1/2', C: '3/8', D: '1' },
      correctOption: 'a',
      marks: 3,
      negativeMarks: 0,
      explanation: '  Common denominator is 8.  ',
      diagramUrl: '/diagrams/q1.png',
      originYear: 2024,
    });

    expect(valid.questionText).toBe('Find the value of $3/4 + 1/8$.');
    expect(valid.correctOption).toBe('A');
    expect(valid.topicLabel).toBe('Fractions');
    expect(valid.explanation).toBe('Common denominator is 8.');

    // Invalid correct option outside A-D
    expect(() =>
      validateAndNormalizeQuestionContent({
        examId: 'exam-aissee',
        targetClass: 6,
        subjectId: 'subj-1',
        sectionId: 'sec-1',
        difficulty: 'easy',
        questionText: 'Valid stem text here',
        options: { A: '1', B: '2', C: '3', D: '4' },
        correctOption: 'E',
        marks: 2,
      })
    ).toThrow(InvalidAdminInputError);

    // Missing option D
    expect(() =>
      validateAndNormalizeQuestionContent({
        examId: 'exam-aissee',
        targetClass: 6,
        subjectId: 'subj-1',
        sectionId: 'sec-1',
        difficulty: 'easy',
        questionText: 'Valid stem text here',
        options: { A: '1', B: '2', C: '3' },
        correctOption: 'A',
        marks: 2,
      })
    ).toThrow(InvalidAdminInputError);

    // Unsafe javascript: diagram URL
    expect(() =>
      validateAndNormalizeQuestionContent({
        examId: 'exam-aissee',
        targetClass: 6,
        subjectId: 'subj-1',
        sectionId: 'sec-1',
        difficulty: 'easy',
        questionText: 'Valid stem text here',
        options: { A: '1', B: '2', C: '3', D: '4' },
        correctOption: 'A',
        marks: 2,
        diagramUrl: 'javascript:alert(1)',
      })
    ).toThrow(InvalidAdminInputError);
  });

  it('restricts branching/editing by lifecycle state and enforces monotonic version sequencing', () => {
    expect(() =>
      assertQuestionVersionEditableForNewRevision(makeVersion({ lifecycleStatus: 'published' }))
    ).not.toThrow();
    expect(() =>
      assertQuestionVersionEditableForNewRevision(makeVersion({ lifecycleStatus: 'approved' }))
    ).not.toThrow();
    expect(() =>
      assertQuestionVersionEditableForNewRevision(makeVersion({ lifecycleStatus: 'rejected' }))
    ).not.toThrow();
    expect(() =>
      assertQuestionVersionEditableForNewRevision(makeVersion({ lifecycleStatus: 'draft' }))
    ).not.toThrow();

    expect(() =>
      assertQuestionVersionEditableForNewRevision(makeVersion({ lifecycleStatus: 'in_review' }))
    ).toThrow(InvalidLifecycleTransitionError);
    expect(() =>
      assertQuestionVersionEditableForNewRevision(makeVersion({ lifecycleStatus: 'retired' }))
    ).toThrow(InvalidLifecycleTransitionError);

    const seq = computeNextQuestionVersionNumber(
      [{ versionNumber: 1 }, { versionNumber: 2 }],
      2
    );
    expect(seq).toEqual({ latestVersionNumber: 2, nextVersionNumber: 3 });

    expect(() =>
      computeNextQuestionVersionNumber([{ versionNumber: 1 }, { versionNumber: 2 }], 1)
    ).toThrow(AdminConflictError);
  });
});
