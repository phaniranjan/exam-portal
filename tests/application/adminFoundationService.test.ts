import { describe, expect, it, vi } from 'vitest';
vi.mock('server-only', () => ({}));
import { assertSafeStudentPayload } from '@/src/application/dto/serverAssertions';
import {
  AdminFoundationService,
  type AdminFoundationRepository,
} from '@/src/application/services/adminFoundationService';
import {
  AdminForbiddenError,
  FourEyesViolationError,
  type AdminAuditLogInput,
  type AdminPrincipal,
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
  it('computes dashboard counts, enforces RBAC on exam vs taxonomy writes, and records audit logs', async () => {
    const audits: AdminAuditLogInput[] = [];
    const repo: AdminFoundationRepository = {
      listExams: vi.fn(async () => [
        {
          id: 'exam-aissee',
          slug: 'aissee',
          name: 'AISSEE',
          targetClasses: [6, 9],
          createdAt: '2026-12-01T00:00:00.000Z',
        },
      ]),
      createExam: vi.fn(async (input) => ({
        id: 'exam-jnvst',
        slug: input.slug,
        name: input.name,
        targetClasses: input.targetClasses,
        createdAt: '2026-12-12T07:00:00.000Z',
      })),
      updateExamTargetClasses: vi.fn(),
      listSubjects: vi.fn(async () => []),
      createSubject: vi.fn(async (input) => ({
        id: 'subj-new',
        examId: input.examId,
        targetClass: input.targetClass,
        slug: input.slug,
        name: input.name,
        displayOrder: input.displayOrder,
        isActive: true,
        createdAt: '2026-12-12T07:00:00.000Z',
      })),
      setSubjectActive: vi.fn(),
      listExamSections: vi.fn(async () => []),
      createExamSection: vi.fn(async (input) => ({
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
      })),
      setExamSectionActive: vi.fn(),
      listQuestionVersions: vi.fn(async () => [
        makeVersion({ id: 'qv-1', lifecycleStatus: 'draft' }),
        makeVersion({ id: 'qv-2', lifecycleStatus: 'in_review' }),
        makeVersion({ id: 'qv-3', lifecycleStatus: 'published' }),
      ]),
      findQuestionVersionById: vi.fn(async () => makeVersion()),
      applyQuestionLifecycleTransition: vi.fn(),
      listRecentAuditLogs: vi.fn(async () => []),
      appendAuditLog: vi.fn(async (entry) => {
        audits.push(entry);
      }),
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

    // Admin can create exam + audit logged
    const admin = makePrincipal({ id: 'staff-adm-1', roles: ['admin'] });
    const createdExam = await service.createExam(admin, {
      slug: 'jnvst',
      name: 'JNVST',
      targetClasses: [6, 9],
    });
    expect(createdExam.slug).toBe('jnvst');
    expect(audits).toHaveLength(1);
    expect(audits[0]?.action).toBe('EXAM_CREATED');

    // Content manager can create subject + section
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

  it('enforces four-eyes approval and emits safe question bank DTOs without answer keys', async () => {
    const stored = makeVersion({ lifecycleStatus: 'in_review', preparedBy: 'staff-cm-1' });
    const repo: AdminFoundationRepository = {
      listExams: vi.fn(async () => []),
      createExam: vi.fn(),
      updateExamTargetClasses: vi.fn(),
      listSubjects: vi.fn(async () => []),
      createSubject: vi.fn(),
      setSubjectActive: vi.fn(),
      listExamSections: vi.fn(async () => []),
      createExamSection: vi.fn(),
      setExamSectionActive: vi.fn(),
      listQuestionVersions: vi.fn(async () => [stored]),
      findQuestionVersionById: vi.fn(async () => stored),
      applyQuestionLifecycleTransition: vi.fn(async (input) => ({
        ...stored,
        lifecycleStatus: input.nextStatus,
        reviewedBy: input.reviewedBy,
        approvedBy: input.approvedBy,
        approvedAt: input.approvedAt,
        publishedBy: input.publishedBy,
        publishedAt: input.publishedAt,
      })),
      listRecentAuditLogs: vi.fn(async () => []),
      appendAuditLog: vi.fn(async () => {}),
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

    const independentReviewer = makePrincipal({ id: 'staff-rev-2', roles: ['reviewer'] });
    const approved = await service.transitionQuestionVersionLifecycle(independentReviewer, {
      versionId: 'qv-100',
      action: 'approve',
      reviewNotes: 'Approved after verification',
    });
    expect(approved.lifecycleStatus).toBe('approved');
    expect(approved.approvedBy).toBe('staff-rev-2');

    const listed = await service.listQuestionBank(independentReviewer, {});
    expect(listed.items).toHaveLength(1);
    expect(() => assertSafeStudentPayload(listed)).not.toThrow();
  });
});
