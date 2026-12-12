import { describe, expect, it, vi } from 'vitest';
vi.mock('server-only', () => ({}));
import { assertSafeStudentPayload } from '@/src/application/dto/serverAssertions';
import {
  AdminFoundationService,
  type AdminFoundationRepository,
} from '@/src/application/services/adminFoundationService';
import {
  AdminConflictError,
  AdminForbiddenError,
  FourEyesViolationError,
  InvalidAdminInputError,
  type AdminAuditLogInput,
  type AdminExamSummary,
  type AdminPrincipal,
  type AdminSubjectSummary,
  type QuestionVersionRecord,
} from '@/src/domain/admin';

function makePrincipal(overrides: Partial<AdminPrincipal> = {}): AdminPrincipal {
  return {
    id: 'staff-adm-1',
    accountType: 'staff',
    accountStatus: 'active',
    displayName: 'Portal Admin',
    email: 'admin@example.org',
    roles: ['admin'],
    ...overrides,
  };
}

function makeVersion(overrides: Partial<QuestionVersionRecord> = {}): QuestionVersionRecord {
  return {
    id: 'qv-100',
    questionId: 'q-100',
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
    originSource: 'AI_EXTRACTED',
    aiConfidenceScore: 0.94,
    lifecycleStatus: 'in_review',
    questionText: 'Compute $2/3 + 1/6$.',
    options: { A: '5/6', B: '1/2', C: '3/6', D: '1' },
    diagramUrl: null,
    originYear: 2024,
    preparedBy: 'staff-cm-1',
    reviewedBy: null,
    approvedBy: null,
    publishedBy: null,
    reviewNotes: null,
    submittedForReviewAt: '2026-12-12T07:00:00.000Z',
    approvedAt: null,
    publishedAt: null,
    retiredAt: null,
    createdAt: '2026-12-12T06:50:00.000Z',
    updatedAt: '2026-12-12T07:00:00.000Z',
    ...overrides,
  };
}

describe('Phase 2.7 AdminFoundationService (TDD)', () => {
  it('computes dashboard counts, enforces RBAC on exam vs taxonomy writes, and atomically records audit logs', async () => {
    const audits: AdminAuditLogInput[] = [];
    const exams: AdminExamSummary[] = [
      {
        id: 'exam-aissee',
        slug: 'aissee',
        name: 'AISSEE',
        targetClasses: [6, 9],
        createdAt: '2026-12-01T00:00:00.000Z',
      },
    ];
    const subjects: AdminSubjectSummary[] = [];

    const repo: AdminFoundationRepository = {
      listExams: vi.fn(async () => exams),
      findExamById: vi.fn(async (id) => exams.find((e) => e.id === id) ?? null),
      createExamWithAudit: vi.fn(async (input, audit) => {
        const created: AdminExamSummary = {
          id: 'exam-jnvst',
          slug: input.slug,
          name: input.name,
          targetClasses: input.targetClasses,
          createdAt: '2026-12-12T07:00:00.000Z',
        };
        exams.push(created);
        audits.push(audit);
        return created;
      }),
      updateExamTargetClassesWithAudit: vi.fn(),
      listSubjects: vi.fn(async () => subjects),
      findSubjectById: vi.fn(async (id) => subjects.find((s) => s.id === id) ?? null),
      createSubjectWithAudit: vi.fn(async (input, audit) => {
        const created: AdminSubjectSummary = {
          id: 'subj-new',
          examId: input.examId,
          targetClass: input.targetClass,
          slug: input.slug,
          name: input.name,
          displayOrder: input.displayOrder,
          isActive: true,
          createdAt: '2026-12-12T07:00:00.000Z',
        };
        subjects.push(created);
        audits.push(audit);
        return created;
      }),
      setSubjectActiveWithAudit: vi.fn(),
      listExamSections: vi.fn(async () => []),
      createExamSectionWithAudit: vi.fn(async (input, audit) => {
        audits.push(audit);
        return {
          id: 'sec-new',
          examId: input.examId,
          targetClass: input.targetClass,
          subjectId: input.subjectId,
          slug: input.slug,
          name: input.name,
          displayOrder: input.displayOrder,
          defaultQuestionCount: input.defaultQuestionCount,
          defaultMarksPerQuestion: input.defaultMarksPerQuestion,
          isActive: true,
          createdAt: '2026-12-12T07:00:00.000Z',
        };
      }),
      setExamSectionActiveWithAudit: vi.fn(),
      listQuestionVersions: vi.fn(async () => [
        makeVersion({ id: 'qv-1', lifecycleStatus: 'draft' }),
        makeVersion({ id: 'qv-2', lifecycleStatus: 'in_review' }),
        makeVersion({ id: 'qv-3', lifecycleStatus: 'published' }),
      ]),
      findQuestionVersionById: vi.fn(async () => makeVersion()),
      applyQuestionLifecycleTransitionWithAudit: vi.fn(),
      listRecentAuditLogs: vi.fn(async () => []),
    };

    const service = new AdminFoundationService(repo, () => '2026-12-12T08:00:00.000Z');
    const summary = await service.getDashboardSummary(makePrincipal({ roles: ['reviewer'] }));
    expect(summary.lifecycleCounts.draft).toBe(1);
    expect(summary.lifecycleCounts.in_review).toBe(1);
    expect(summary.lifecycleCounts.published).toBe(1);
    expect(() => assertSafeStudentPayload(summary)).not.toThrow();

    // Content manager cannot create exams (403)
    const cm = makePrincipal({ id: 'staff-cm-1', roles: ['content_manager'] });
    await expect(
      service.createExam(cm, { slug: 'jnvst', name: 'JNVST', targetClasses: [6, 9] })
    ).rejects.toThrow(AdminForbiddenError);

    // Admin can create exam + atomic audit logged
    const admin = makePrincipal({ id: 'staff-adm-1', roles: ['admin'] });
    const createdExam = await service.createExam(admin, {
      slug: 'jnvst',
      name: 'JNVST',
      targetClasses: [6, 9],
    });
    expect(createdExam.slug).toBe('jnvst');
    expect(audits).toHaveLength(1);
    expect(audits[0]?.action).toBe('EXAM_CREATED');

    // Content manager can create subject + section matching exam and targetClass
    await service.createSubject(cm, {
      examId: 'exam-aissee',
      targetClass: 6,
      slug: 'mathematics',
      name: 'Mathematics',
      displayOrder: 1,
    });
    await service.createExamSection(cm, {
      examId: 'exam-aissee',
      targetClass: 6,
      subjectId: 'subj-new',
      slug: 'arithmetic',
      name: 'Arithmetic',
      displayOrder: 1,
      defaultQuestionCount: 50,
      defaultMarksPerQuestion: 3,
    });
    expect(audits).toHaveLength(3);
  });

  it('rejects cross-exam or cross-class taxonomy links in service validation before repository write', async () => {
    const exams: AdminExamSummary[] = [
      {
        id: 'exam-aissee',
        slug: 'aissee',
        name: 'AISSEE',
        targetClasses: [6],
        createdAt: '2026-12-01T00:00:00.000Z',
      },
      {
        id: 'exam-jnvst',
        slug: 'jnvst',
        name: 'JNVST',
        targetClasses: [6, 9],
        createdAt: '2026-12-01T00:00:00.000Z',
      },
    ];
    const jnvstClass9Subject: AdminSubjectSummary = {
      id: 'subj-jnvst-9',
      examId: 'exam-jnvst',
      targetClass: 9,
      slug: 'science',
      name: 'Science',
      displayOrder: 1,
      isActive: true,
      createdAt: '2026-12-01T00:00:00.000Z',
    };
    const createSubjectWithAudit = vi.fn();
    const createExamSectionWithAudit = vi.fn();

    const repo: AdminFoundationRepository = {
      listExams: vi.fn(async () => exams),
      findExamById: vi.fn(async (id) => exams.find((e) => e.id === id) ?? null),
      createExamWithAudit: vi.fn(),
      updateExamTargetClassesWithAudit: vi.fn(),
      listSubjects: vi.fn(async () => [jnvstClass9Subject]),
      findSubjectById: vi.fn(async (id) =>
        id === jnvstClass9Subject.id ? jnvstClass9Subject : null
      ),
      createSubjectWithAudit,
      setSubjectActiveWithAudit: vi.fn(),
      listExamSections: vi.fn(async () => []),
      createExamSectionWithAudit,
      setExamSectionActiveWithAudit: vi.fn(),
      listQuestionVersions: vi.fn(async () => []),
      findQuestionVersionById: vi.fn(async () => null),
      applyQuestionLifecycleTransitionWithAudit: vi.fn(),
      listRecentAuditLogs: vi.fn(async () => []),
    };

    const service = new AdminFoundationService(repo);
    const cm = makePrincipal({ id: 'staff-cm-1', roles: ['content_manager'] });

    // Subject for Class 9 on an exam configured only for Class 6 must fail
    await expect(
      service.createSubject(cm, {
        examId: 'exam-aissee',
        targetClass: 9,
        slug: 'science',
        name: 'Science',
        displayOrder: 1,
      })
    ).rejects.toThrow(InvalidAdminInputError);
    expect(createSubjectWithAudit).not.toHaveBeenCalled();

    // Section for AISSEE Class 6 linked to JNVST Class 9 subject must fail
    await expect(
      service.createExamSection(cm, {
        examId: 'exam-aissee',
        targetClass: 6,
        subjectId: 'subj-jnvst-9',
        slug: 'science-sec',
        name: 'Science Section',
        displayOrder: 1,
        defaultQuestionCount: 25,
        defaultMarksPerQuestion: 2,
      })
    ).rejects.toThrow(InvalidAdminInputError);
    expect(createExamSectionWithAudit).not.toHaveBeenCalled();
  });

  it('enforces four-eyes approval, handles competing concurrent transitions as AdminConflictError, and emits safe DTOs', async () => {
    let stored = makeVersion({ lifecycleStatus: 'in_review', preparedBy: 'staff-cm-1' });
    const repo: AdminFoundationRepository = {
      listExams: vi.fn(async () => []),
      findExamById: vi.fn(async () => null),
      createExamWithAudit: vi.fn(),
      updateExamTargetClassesWithAudit: vi.fn(),
      listSubjects: vi.fn(async () => []),
      findSubjectById: vi.fn(async () => null),
      createSubjectWithAudit: vi.fn(),
      setSubjectActiveWithAudit: vi.fn(),
      listExamSections: vi.fn(async () => []),
      createExamSectionWithAudit: vi.fn(),
      setExamSectionActiveWithAudit: vi.fn(),
      listQuestionVersions: vi.fn(async () => [stored]),
      findQuestionVersionById: vi.fn(async () => stored),
      applyQuestionLifecycleTransitionWithAudit: vi.fn(async (input) => {
        if (stored.lifecycleStatus !== input.previousStatus) {
          throw new AdminConflictError(
            `Concurrent lifecycle conflict: expected "${input.previousStatus}", found "${stored.lifecycleStatus}".`
          );
        }
        stored = {
          ...stored,
          lifecycleStatus: input.nextStatus,
          reviewedBy: input.reviewedBy,
          approvedBy: input.approvedBy,
          approvedAt: input.approvedAt,
          publishedBy: input.publishedBy,
          publishedAt: input.publishedAt,
        };
        return stored;
      }),
      listRecentAuditLogs: vi.fn(async () => []),
    };

    const service = new AdminFoundationService(repo, () => '2026-12-12T08:00:00.000Z');
    const cmReviewer = makePrincipal({
      id: 'staff-cm-1',
      roles: ['content_manager', 'reviewer'],
    });
    await expect(
      service.transitionQuestionVersionLifecycle(cmReviewer, {
        versionId: 'qv-100',
        action: 'approve',
      })
    ).rejects.toThrow(FourEyesViolationError);

    // Simulate two reviewers reading `in_review` concurrently before the first transition commits
    const reviewer1 = makePrincipal({ id: 'staff-rev-1', roles: ['reviewer'] });
    const reviewer2 = makePrincipal({ id: 'staff-rev-2', roles: ['reviewer'] });

    // Force findQuestionVersionById to return the pre-transition snapshot (`in_review`) for both reads
    vi.mocked(repo.findQuestionVersionById).mockResolvedValueOnce(stored).mockResolvedValueOnce(stored);

    const first = await service.transitionQuestionVersionLifecycle(reviewer1, {
      versionId: 'qv-100',
      action: 'approve',
      reviewNotes: 'Approved by Reviewer 1',
    });
    expect(first.lifecycleStatus).toBe('approved');
    expect(first.approvedBy).toBe('staff-rev-1');

    // Second reviewer's stale read still claims `in_review` -> repository rejects with AdminConflictError
    await expect(
      service.transitionQuestionVersionLifecycle(reviewer2, {
        versionId: 'qv-100',
        action: 'reject',
        reviewNotes: 'Late competing rejection',
      })
    ).rejects.toThrow(AdminConflictError);
    expect(stored.lifecycleStatus).toBe('approved');
    expect(stored.approvedBy).toBe('staff-rev-1');

    const listed = await service.listQuestionBank(reviewer1, {});
    expect(listed.items).toHaveLength(1);
    expect(() => assertSafeStudentPayload(listed)).not.toThrow();
  });
});
