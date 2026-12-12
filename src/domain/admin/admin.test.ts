import { describe, expect, it } from 'vitest';
import {
  assertStaffCapability,
  filterAndPaginateQuestionVersions,
  FourEyesViolationError,
  AdminForbiddenError,
  InvalidAdminInputError,
  InvalidLifecycleTransitionError,
  transitionQuestionLifecycle,
  type AdminPrincipal,
  type QuestionVersionRecord,
} from '@/src/domain/admin';

function makeStaff(overrides: Partial<AdminPrincipal> = {}): AdminPrincipal {
  return {
    id: 'staff-1',
    accountType: 'staff',
    accountStatus: 'active',
    displayName: 'Content Lead',
    email: 'lead@example.org',
    roles: ['content_manager'],
    ...overrides,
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
    subjectId: 'subj-math',
    subjectName: 'Mathematics',
    sectionId: 'sec-math',
    sectionName: 'Mathematics',
    topicLabel: 'Fractions',
    difficulty: 'medium',
    questionType: 'single_choice',
    originSource: 'MANUAL_AUTHORED',
    aiConfidenceScore: null,
    lifecycleStatus: 'draft',
    questionText: 'What is $1/2 + 1/4$?',
    options: { A: '3/4', B: '1/2', C: '1/4', D: '1' },
    diagramUrl: null,
    originYear: 2024,
    preparedBy: 'staff-cm',
    reviewedBy: null,
    approvedBy: null,
    publishedBy: null,
    reviewNotes: null,
    submittedForReviewAt: null,
    approvedAt: null,
    publishedAt: null,
    retiredAt: null,
    createdAt: '2026-12-12T00:00:00.000Z',
    updatedAt: '2026-12-12T00:00:00.000Z',
    ...overrides,
  };
}

describe('Admin RBAC, Question Lifecycle & Filters Domain (Phase 2.7 TDD)', () => {
  it('enforces staff RBAC matrix cleanly across admin, content_manager, reviewer, and non-staff roles', () => {
    const admin = makeStaff({ id: 'adm-1', roles: ['admin'] });
    const cm = makeStaff({ id: 'cm-1', roles: ['content_manager'] });
    const reviewer = makeStaff({ id: 'rev-1', roles: ['reviewer'] });
    const suspended = makeStaff({ id: 'adm-2', roles: ['admin'], accountStatus: 'suspended' });
    const studentLike = makeStaff({ accountType: 'student' as 'staff', roles: ['student' as 'admin'] });

    expect(() => assertStaffCapability(admin, 'manage_exams')).not.toThrow();
    expect(() => assertStaffCapability(cm, 'manage_exams')).toThrow(AdminForbiddenError);
    expect(() => assertStaffCapability(cm, 'manage_taxonomy')).not.toThrow();
    expect(() => assertStaffCapability(reviewer, 'manage_taxonomy')).toThrow(AdminForbiddenError);
    expect(() => assertStaffCapability(reviewer, 'review_question_decision')).not.toThrow();
    expect(() => assertStaffCapability(cm, 'review_question_decision')).toThrow(AdminForbiddenError);
    expect(() => assertStaffCapability(suspended, 'view_admin_portal')).toThrow(AdminForbiddenError);
    expect(() => assertStaffCapability(studentLike, 'view_admin_portal')).toThrow(AdminForbiddenError);
  });

  it('enforces draft -> in_review -> approved -> published transitions and blocks AI/manual auto-publish', () => {
    const cm = makeStaff({ id: 'staff-cm', roles: ['content_manager'] });
    const reviewer = makeStaff({ id: 'staff-rev', roles: ['reviewer'] });
    const admin = makeStaff({ id: 'staff-adm', roles: ['admin'] });
    const now = '2026-12-12T08:00:00.000Z';

    const aiDraft = makeVersion({
      originSource: 'AI_EXTRACTED',
      aiConfidenceScore: 0.99,
      lifecycleStatus: 'draft',
      preparedBy: 'staff-cm',
    });

    // Cannot skip in_review/approved even with 0.99 AI confidence or admin role
    expect(() =>
      transitionQuestionLifecycle({
        version: aiDraft,
        action: 'publish',
        actor: admin,
        nowIso: now,
      })
    ).toThrow(InvalidLifecycleTransitionError);

    expect(() =>
      transitionQuestionLifecycle({
        version: aiDraft,
        action: 'approve',
        actor: reviewer,
        nowIso: now,
      })
    ).toThrow(InvalidLifecycleTransitionError);

    const submitted = transitionQuestionLifecycle({
      version: aiDraft,
      action: 'submit_for_review',
      actor: cm,
      nowIso: now,
    });
    expect(submitted.nextStatus).toBe('in_review');

    // Four-eyes blocks preparer from approving their own work even if given reviewer role
    const cmAlsoReviewer = makeStaff({ id: 'staff-cm', roles: ['content_manager', 'reviewer'] });
    expect(() =>
      transitionQuestionLifecycle({
        version: { ...aiDraft, lifecycleStatus: submitted.nextStatus },
        action: 'approve',
        actor: cmAlsoReviewer,
        nowIso: now,
      })
    ).toThrow(FourEyesViolationError);

    // Distinct reviewer approves and publishes cleanly
    const approved = transitionQuestionLifecycle({
      version: { ...aiDraft, lifecycleStatus: submitted.nextStatus },
      action: 'approve',
      actor: reviewer,
      reviewNotes: 'Verified against 2024 paper',
      nowIso: now,
    });
    expect(approved.nextStatus).toBe('approved');
    expect(approved.approvedBy).toBe('staff-rev');

    const published = transitionQuestionLifecycle({
      version: {
        ...aiDraft,
        lifecycleStatus: approved.nextStatus,
        approvedBy: approved.approvedBy,
        approvedAt: approved.approvedAt,
      },
      action: 'publish',
      actor: reviewer,
      nowIso: now,
    });
    expect(published.nextStatus).toBe('published');
    expect(published.publishedBy).toBe('staff-rev');

    // Reject requires notes
    expect(() =>
      transitionQuestionLifecycle({
        version: makeVersion({ lifecycleStatus: 'in_review' }),
        action: 'reject',
        actor: reviewer,
        reviewNotes: '   ',
        nowIso: now,
      })
    ).toThrow(InvalidAdminInputError);
  });

  it('filters and paginates question bank versions cleanly', () => {
    const items = [
      makeVersion({ id: 'qv-1', targetClass: 6, lifecycleStatus: 'draft', questionText: 'Fractions sum' }),
      makeVersion({ id: 'qv-2', targetClass: 9, lifecycleStatus: 'in_review', originSource: 'AI_EXTRACTED', questionText: 'Algebra linear equation' }),
      makeVersion({ id: 'qv-3', targetClass: 6, lifecycleStatus: 'published', questionText: 'Percentage discount' }),
    ];

    const filtered = filterAndPaginateQuestionVersions(items, {
      targetClass: 6,
      searchQuery: 'discount',
      page: 1,
      pageSize: 10,
    });
    expect(filtered.items.map((i) => i.id)).toEqual(['qv-3']);
    expect(filtered.pagination.totalItems).toBe(1);
  });
});
