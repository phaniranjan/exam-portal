import { describe, expect, it, vi } from 'vitest';
vi.mock('server-only', () => ({}));
import { assertSafeStudentPayload } from '@/src/application/dto/serverAssertions';
import { AdminAuthoringService } from '@/src/application/services/adminAuthoringService';
import type {
  AdminExamSectionSummary,
  AdminExamSummary,
  AdminPrincipal,
  AdminSubjectSummary,
  QuestionVersionRecord,
} from '@/src/domain/admin';
import {
  AdminConflictError,
  AdminForbiddenError,
  InvalidAdminInputError,
  InvalidLifecycleTransitionError,
} from '@/src/domain/admin';

function makePrincipal(overrides: Partial<AdminPrincipal> = {}): AdminPrincipal {
  return {
    id: 'staff-cm-1',
    accountType: 'staff',
    accountStatus: 'active',
    displayName: 'Content Author',
    email: 'author@example.org',
    roles: ['content_manager'],
    ...overrides,
  };
}

describe('Phase 2.8 AdminAuthoringService (TDD)', () => {
  const aisseeExam: AdminExamSummary = {
    id: 'exam-aissee',
    slug: 'aissee',
    name: 'AISSEE',
    targetClasses: [6, 9],
    createdAt: '2026-12-01T00:00:00.000Z',
  };
  const mathSubject: AdminSubjectSummary = {
    id: 'subj-math-6',
    examId: 'exam-aissee',
    targetClass: 6,
    slug: 'mathematics',
    name: 'Mathematics',
    displayOrder: 1,
    isActive: true,
    createdAt: '2026-12-01T00:00:00.000Z',
  };
  const mathSection: AdminExamSectionSummary = {
    id: 'sec-math-6',
    examId: 'exam-aissee',
    targetClass: 6,
    subjectId: 'subj-math-6',
    slug: 'mathematics',
    name: 'Mathematics',
    displayOrder: 1,
    defaultQuestionCount: 50,
    defaultMarksPerQuestion: 3,
    isActive: true,
    createdAt: '2026-12-01T00:00:00.000Z',
  };

  function createRepoStub() {
    const versions: Array<{
      version: QuestionVersionRecord;
      answerKey: {
        id: string;
        questionVersionId: string;
        revisionNumber: number;
        isCurrent: boolean;
        correctOption: string;
        marks: number;
        negativeMarks: number;
        explanation: string | null;
      };
    }> = [];

    return {
      versions,
      repo: {
        findExamById: vi.fn(async (id: string) => (id === aisseeExam.id ? aisseeExam : null)),
        findSubjectById: vi.fn(async (id: string) => (id === mathSubject.id ? mathSubject : null)),
        findExamSectionById: vi.fn(async (id: string) =>
          id === mathSection.id ? mathSection : null
        ),
        createQuestionWithAnswerKeyAndAudit: vi.fn(async (input) => {
          const version: QuestionVersionRecord = {
            id: 'qv-1',
            questionId: 'q-1',
            versionNumber: 1,
            examId: input.examId,
            examSlug: 'aissee',
            examName: 'AISSEE',
            targetClass: input.targetClass,
            subjectId: input.subjectId,
            subjectName: mathSubject.name,
            sectionId: input.sectionId,
            sectionName: mathSection.name,
            topicLabel: input.topicLabel,
            difficulty: input.difficulty,
            questionType: 'single_choice',
            originSource: 'MANUAL_AUTHORED',
            aiConfidenceScore: null,
            lifecycleStatus: 'draft',
            questionText: input.questionText,
            options: input.options,
            diagramUrl: input.diagramUrl,
            originYear: input.originYear,
            preparedBy: input.actorUserId,
            reviewedBy: null,
            approvedBy: null,
            publishedBy: null,
            reviewNotes: null,
            submittedForReviewAt: null,
            approvedAt: null,
            publishedAt: null,
            retiredAt: null,
            createdAt: '2026-12-12T08:00:00.000Z',
            updatedAt: '2026-12-12T08:00:00.000Z',
          };
          const answerKey = {
            id: 'key-1',
            questionVersionId: version.id,
            revisionNumber: 1,
            isCurrent: false,
            correctOption: input.correctOption,
            marks: input.marks,
            negativeMarks: input.negativeMarks,
            explanation: input.explanation,
          };
          versions.push({ version, answerKey });
          return { version, answerKey };
        }),
        getQuestionAuthoringHistory: vi.fn(async (questionId: string) =>
          versions
            .filter((entry) => entry.version.questionId === questionId)
            .sort((a, b) => b.version.versionNumber - a.version.versionNumber)
        ),
        createQuestionVersionWithAnswerKeyAndAudit: vi.fn(async (input) => {
          const maxVersion = Math.max(...versions.map((v) => v.version.versionNumber));
          if (
            input.expectedLatestVersionNumber !== undefined &&
            maxVersion !== input.expectedLatestVersionNumber
          ) {
            throw new AdminConflictError('Concurrent version edit conflict.');
          }
          const nextNum = maxVersion + 1;
          const version: QuestionVersionRecord = {
            ...versions[0]!.version,
            id: `qv-${nextNum}`,
            versionNumber: nextNum,
            lifecycleStatus: 'draft',
            questionText: input.questionText,
            options: input.options,
            preparedBy: input.actorUserId,
            approvedBy: null,
            publishedBy: null,
            approvedAt: null,
            publishedAt: null,
          };
          const answerKey = {
            id: `key-${nextNum}`,
            questionVersionId: version.id,
            revisionNumber: nextNum,
            isCurrent: false,
            correctOption: input.correctOption,
            marks: input.marks,
            negativeMarks: input.negativeMarks,
            explanation: input.explanation,
          };
          versions.push({ version, answerKey });
          return { version, answerKey };
        }),
      },
    };
  }

  it('creates draft v1 atomically, blocks reviewer from authoring, and enforces taxonomy links', async () => {
    const { repo } = createRepoStub();
    const service = new AdminAuthoringService(repo);

    await expect(
      service.createQuestion(makePrincipal({ roles: ['reviewer'] }), {
        examId: aisseeExam.id,
        targetClass: 6,
        subjectId: mathSubject.id,
        sectionId: mathSection.id,
        difficulty: 'medium',
        questionText: 'What is $1/2 + 1/4$?',
        options: { A: '3/4', B: '1/2', C: '1/4', D: '1' },
        correctOption: 'A',
        marks: 3,
      })
    ).rejects.toThrow(AdminForbiddenError);

    // Mismatched targetClass against subject fails validation before repository call
    await expect(
      service.createQuestion(makePrincipal(), {
        examId: aisseeExam.id,
        targetClass: 9,
        subjectId: mathSubject.id,
        sectionId: mathSection.id,
        difficulty: 'medium',
        questionText: 'What is $1/2 + 1/4$?',
        options: { A: '3/4', B: '1/2', C: '1/4', D: '1' },
        correctOption: 'A',
        marks: 3,
      })
    ).rejects.toThrow(InvalidAdminInputError);
    expect(repo.createQuestionWithAnswerKeyAndAudit).not.toHaveBeenCalled();

    const created = await service.createQuestion(makePrincipal(), {
      examId: aisseeExam.id,
      targetClass: 6,
      subjectId: mathSubject.id,
      sectionId: mathSection.id,
      difficulty: 'medium',
      questionText: 'What is $1/2 + 1/4$?',
      options: { A: '3/4', B: '1/2', C: '1/4', D: '1' },
      correctOption: 'A',
      marks: 3,
      explanation: 'Add numerators after equal denominator.',
    });

    expect(created.version.versionNumber).toBe(1);
    expect(created.version.lifecycleStatus).toBe('draft');
    expect(created.answerKey.correctOption).toBe('A');
    expect(created.answerKey.isCurrent).toBe(false);
    // QuestionVersionRecord itself must never carry answer-key fields
    expect(() => assertSafeStudentPayload(created.version)).not.toThrow();
  });

  it('creates new immutable v2 preserving published v1, blocks in_review edits, and handles concurrency', async () => {
    const { repo, versions } = createRepoStub();
    const service = new AdminAuthoringService(repo);
    const author = makePrincipal();

    await service.createQuestion(author, {
      examId: aisseeExam.id,
      targetClass: 6,
      subjectId: mathSubject.id,
      sectionId: mathSection.id,
      difficulty: 'easy',
      questionText: 'Original published question',
      options: { A: '1', B: '2', C: '3', D: '4' },
      correctOption: 'B',
      marks: 3,
      explanation: 'Answer is B',
    });

    // Mark v1 in_review -> must block branching a new version while under review
    versions[0]!.version = { ...versions[0]!.version, lifecycleStatus: 'in_review' };
    await expect(
      service.createNewVersion(author, {
        questionId: 'q-1',
        baseVersionId: 'qv-1',
        expectedLatestVersionNumber: 1,
        examId: aisseeExam.id,
        targetClass: 6,
        subjectId: mathSubject.id,
        sectionId: mathSection.id,
        difficulty: 'easy',
        questionText: 'Edited while in_review',
        options: { A: '1', B: '2', C: '3', D: '4' },
        correctOption: 'C',
        marks: 3,
      })
    ).rejects.toThrow(InvalidLifecycleTransitionError);

    // Mark v1 published -> authoring v2 creates immutable draft v2 leaving v1 intact
    versions[0]!.version = { ...versions[0]!.version, lifecycleStatus: 'published' };
    versions[0]!.answerKey = { ...versions[0]!.answerKey, isCurrent: true };

    const v2 = await service.createNewVersion(makePrincipal({ id: 'staff-adm-2', roles: ['admin'] }), {
      questionId: 'q-1',
      baseVersionId: 'qv-1',
      expectedLatestVersionNumber: 1,
      examId: aisseeExam.id,
      targetClass: 6,
      subjectId: mathSubject.id,
      sectionId: mathSection.id,
      difficulty: 'medium',
      questionText: 'Corrected v2 question stem',
      options: { A: '1', B: '2', C: '3', D: '4' },
      correctOption: 'C',
      marks: 3,
      explanation: 'Updated explanation for v2',
    });

    expect(v2.version.versionNumber).toBe(2);
    expect(v2.version.lifecycleStatus).toBe('draft');
    expect(v2.answerKey.correctOption).toBe('C');
    expect(v2.answerKey.isCurrent).toBe(false);

    // v1 remains published & preserves original answer key B
    const detail = await service.getQuestionDetail(
      makePrincipal({ id: 'staff-rev-1', roles: ['reviewer'] }),
      'q-1'
    );
    expect(detail.versions).toHaveLength(2);
    expect(detail.versions[0]?.version.versionNumber).toBe(2);
    expect(detail.versions[1]?.version.lifecycleStatus).toBe('published');
    expect(detail.versions[1]?.answerKey.correctOption).toBe('B');

    // Stale expectedLatestVersionNumber = 1 fails with AdminConflictError
    await expect(
      service.createNewVersion(author, {
        questionId: 'q-1',
        baseVersionId: 'qv-1',
        expectedLatestVersionNumber: 1,
        examId: aisseeExam.id,
        targetClass: 6,
        subjectId: mathSubject.id,
        sectionId: mathSection.id,
        difficulty: 'medium',
        questionText: 'Stale edit',
        options: { A: '1', B: '2', C: '3', D: '4' },
        correctOption: 'D',
        marks: 3,
      })
    ).rejects.toThrow(AdminConflictError);
  });
});
