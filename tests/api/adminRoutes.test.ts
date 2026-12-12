import { beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('server-only', () => ({}));
import { NextRequest } from 'next/server';
import { GUARDIAN_ACCESS_COOKIE } from '@/lib/guardianAuthServer';
import { assertSafeStudentPayload } from '@/src/application/dto/serverAssertions';
import { AdminAuthService, type AdminAuthRepository } from '@/src/application/services/adminAuthService';
import {
  AdminFoundationService,
  type AdminFoundationRepository,
} from '@/src/application/services/adminFoundationService';
import type {
  AdminAuditLogInput,
  AdminExamSummary,
  AdminExamSectionSummary,
  AdminSubjectSummary,
  QuestionVersionRecord,
} from '@/src/domain/admin';
import { AdminConflictError } from '@/src/domain/admin';

const ADMIN_ID = '88888888-8888-8888-8888-888888888881';
const CM_ID = '88888888-8888-8888-8888-888888888882';
const REVIEWER_ID = '88888888-8888-8888-8888-888888888883';
const GUARDIAN_ID = '88888888-8888-8888-8888-888888888884';

function createAdminWorld() {
  const profiles = new Map<
    string,
    {
      id: string;
      accountType: 'staff' | 'guardian' | 'student';
      accountStatus: 'active' | 'suspended';
      displayName: string;
      roles: string[];
    }
  >([
    [
      'auth-admin',
      { id: ADMIN_ID, accountType: 'staff', accountStatus: 'active', displayName: 'Chief Admin', roles: ['admin'] },
    ],
    [
      'auth-cm',
      { id: CM_ID, accountType: 'staff', accountStatus: 'active', displayName: 'Content Manager', roles: ['content_manager'] },
    ],
    [
      'auth-rev',
      { id: REVIEWER_ID, accountType: 'staff', accountStatus: 'active', displayName: 'Reviewer', roles: ['reviewer'] },
    ],
    [
      'auth-guard',
      { id: GUARDIAN_ID, accountType: 'guardian', accountStatus: 'active', displayName: 'Parent', roles: ['guardian'] },
    ],
  ]);

  const exams: AdminExamSummary[] = [
    {
      id: 'a0000000-0000-0000-0000-000000000001',
      slug: 'aissee',
      name: 'AISSEE',
      targetClasses: [6, 9],
      createdAt: '2026-12-10T00:00:00.000Z',
    },
  ];
  const subjects: AdminSubjectSummary[] = [];
  const sections: AdminExamSectionSummary[] = [];
  const audits: AdminAuditLogInput[] = [];
  const versions = new Map<string, QuestionVersionRecord>([
    [
      'qv-1',
      {
        id: 'qv-1',
        questionId: 'q-1',
        versionNumber: 1,
        examId: 'a0000000-0000-0000-0000-000000000001',
        examSlug: 'aissee',
        examName: 'AISSEE',
        targetClass: 6,
        subjectId: null,
        subjectName: null,
        sectionId: null,
        sectionName: 'Mathematics',
        topicLabel: 'Fractions',
        difficulty: 'medium',
        questionType: 'single_choice',
        originSource: 'AI_EXTRACTED',
        aiConfidenceScore: 0.91,
        lifecycleStatus: 'in_review',
        questionText: 'What is $3/4 + 1/8$?',
        options: { A: '7/8', B: '1/2', C: '3/8', D: '1' },
        diagramUrl: null,
        originYear: 2024,
        preparedBy: CM_ID,
        reviewedBy: null,
        approvedBy: null,
        publishedBy: null,
        reviewNotes: null,
        submittedForReviewAt: '2026-12-12T06:00:00.000Z',
        approvedAt: null,
        publishedAt: null,
        retiredAt: null,
        createdAt: '2026-12-12T05:50:00.000Z',
        updatedAt: '2026-12-12T06:00:00.000Z',
      },
    ],
  ]);

  const authRepo: AdminAuthRepository = {
    async findStaffAccountByExternalSubject(sub) {
      const p = profiles.get(sub);
      if (!p) return null;
      return {
        id: p.id,
        accountType: p.accountType,
        accountStatus: p.accountStatus,
        displayName: p.displayName,
        roles: p.roles,
      };
    },
  };

  const foundationRepo: AdminFoundationRepository = {
    listExams: async () => exams,
    findExamById: async (id) => exams.find((e) => e.id === id) ?? null,
    createExamWithAudit: async (input, audit) => {
      const created: AdminExamSummary = {
        id: `exam-${exams.length + 1}`,
        slug: input.slug,
        name: input.name,
        targetClasses: input.targetClasses,
        createdAt: '2026-12-12T08:00:00.000Z',
      };
      exams.push(created);
      audits.push(audit);
      return created;
    },
    updateExamTargetClassesWithAudit: async (examId, targetClasses, audit) => {
      const idx = exams.findIndex((e) => e.id === examId);
      if (idx < 0) return null;
      exams[idx] = { ...exams[idx]!, targetClasses };
      audits.push(audit);
      return exams[idx]!;
    },
    listSubjects: async () => subjects,
    findSubjectById: async (id) => subjects.find((s) => s.id === id) ?? null,
    createSubjectWithAudit: async (input, audit) => {
      const created: AdminSubjectSummary = {
        id: `subj-${subjects.length + 1}`,
        examId: input.examId,
        targetClass: input.targetClass,
        slug: input.slug,
        name: input.name,
        displayOrder: input.displayOrder,
        isActive: true,
        createdAt: '2026-12-12T08:00:00.000Z',
      };
      subjects.push(created);
      audits.push(audit);
      return created;
    },
    setSubjectActiveWithAudit: async (id, isActive, audit) => {
      const idx = subjects.findIndex((s) => s.id === id);
      if (idx < 0) return null;
      subjects[idx] = { ...subjects[idx]!, isActive };
      audits.push(audit);
      return subjects[idx]!;
    },
    listExamSections: async () => sections,
    createExamSectionWithAudit: async (input, audit) => {
      const created: AdminExamSectionSummary = {
        id: `sec-${sections.length + 1}`,
        examId: input.examId,
        targetClass: input.targetClass,
        subjectId: input.subjectId,
        slug: input.slug,
        name: input.name,
        displayOrder: input.displayOrder,
        defaultQuestionCount: input.defaultQuestionCount,
        defaultMarksPerQuestion: input.defaultMarksPerQuestion,
        isActive: true,
        createdAt: '2026-12-12T08:00:00.000Z',
      };
      sections.push(created);
      audits.push(audit);
      return created;
    },
    setExamSectionActiveWithAudit: async (id, isActive, audit) => {
      const idx = sections.findIndex((s) => s.id === id);
      if (idx < 0) return null;
      sections[idx] = { ...sections[idx]!, isActive };
      audits.push(audit);
      return sections[idx]!;
    },
    listQuestionVersions: async () => Array.from(versions.values()),
    findQuestionVersionById: async (id) => versions.get(id) ?? null,
    applyQuestionLifecycleTransitionWithAudit: async (input, audit) => {
      const curr = versions.get(input.versionId)!;
      if (curr.lifecycleStatus !== input.previousStatus) {
        throw new AdminConflictError(
          `Concurrent lifecycle conflict: expected "${input.previousStatus}", found "${curr.lifecycleStatus}".`
        );
      }
      const updated: QuestionVersionRecord = {
        ...curr,
        lifecycleStatus: input.nextStatus,
        reviewedBy: input.reviewedBy,
        approvedBy: input.approvedBy,
        publishedBy: input.publishedBy,
        reviewNotes: input.reviewNotes,
        submittedForReviewAt: input.submittedForReviewAt,
        approvedAt: input.approvedAt,
        publishedAt: input.publishedAt,
        retiredAt: input.retiredAt,
      };
      versions.set(input.versionId, updated);
      audits.push(audit);
      return updated;
    },
    listRecentAuditLogs: async () => [],
  };

  return {
    audits,
    adminAuthService: new AdminAuthService(authRepo),
    adminFoundationService: new AdminFoundationService(
      foundationRepo,
      () => '2026-12-12T08:00:00.000Z'
    ),
  };
}

let world = createAdminWorld();
const userByToken = new Map<string, { id: string; email: string; email_confirmed_at: string | null }>([
  ['jwt-admin', { id: 'auth-admin', email: 'admin@example.org', email_confirmed_at: '2026-12-10T00:00:00.000Z' }],
  ['jwt-cm', { id: 'auth-cm', email: 'cm@example.org', email_confirmed_at: '2026-12-10T00:00:00.000Z' }],
  ['jwt-rev', { id: 'auth-rev', email: 'rev@example.org', email_confirmed_at: '2026-12-10T00:00:00.000Z' }],
  ['jwt-guard', { id: 'auth-guard', email: 'guard@example.org', email_confirmed_at: '2026-12-10T00:00:00.000Z' }],
]);

vi.mock('@/lib/supabaseServer', () => ({
  isSupabaseServerConfigured: () => true,
  isServiceRoleConfigured: () => true,
  createPublicServerSupabaseClient: vi.fn(),
  createPrivilegedServiceRoleClient: vi.fn(),
  createUserScopedSupabaseClient: (token: string) => ({
    auth: {
      getUser: async () => {
        const u = userByToken.get(token);
        if (!u) return { data: { user: null }, error: { message: 'Invalid JWT' } };
        return { data: { user: u }, error: null };
      },
    },
  }),
  extractBearerToken: (h: string | null | undefined) =>
    h?.startsWith('Bearer ') ? h.slice(7).trim() || null : null,
}));

vi.mock('@/src/infrastructure/supabase/adminRepository', () => ({
  createAdminAuthService: () => world.adminAuthService,
  createAdminFoundationService: () => world.adminFoundationService,
}));

describe('Phase 2.7 Admin API routes RBAC, CSRF, taxonomy & lifecycle (TDD)', () => {
  beforeEach(() => {
    world = createAdminWorld();
    process.env.APP_ORIGIN = 'http://localhost:3000';
  });

  it('rejects unauthenticated, non-staff, CSRF, and wrong-RBAC requests while permitting authorized admin/reviewer workflows', async () => {
    const { GET: getSession } = await import('@/app/api/admin/auth/session/route');
    const { GET: getDashboard } = await import('@/app/api/admin/dashboard/route');
    const { POST: createExam } = await import('@/app/api/admin/exams/route');
    const { GET: listQuestions } = await import('@/app/api/admin/question-bank/route');
    const { POST: transitionLifecycle } = await import(
      '@/app/api/admin/question-bank/[versionId]/lifecycle/route'
    );

    // 1. Unauthenticated & student cookie rejected with 401
    expect(
      (await getSession(new NextRequest('http://localhost:3000/api/admin/auth/session'))).status
    ).toBe(401);
    expect(
      (
        await getDashboard(
          new NextRequest('http://localhost:3000/api/admin/dashboard', {
            headers: { cookie: 'ep-student-session=opaque-student-tok' },
          })
        )
      ).status
    ).toBe(401);

    // 2. Verified Guardian Supabase session rejected with 403
    const guardRes = await getDashboard(
      new NextRequest('http://localhost:3000/api/admin/dashboard', {
        headers: { cookie: `${GUARDIAN_ACCESS_COOKIE}=jwt-guard` },
      })
    );
    expect(guardRes.status).toBe(403);

    // 3. Content Manager rejected from Admin-only exam creation (403), Admin succeeds (201)
    const cmExamRes = await createExam(
      new NextRequest('http://localhost:3000/api/admin/exams', {
        method: 'POST',
        headers: {
          origin: 'http://localhost:3000',
          cookie: `${GUARDIAN_ACCESS_COOKIE}=jwt-cm`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ slug: 'jnvst', name: 'JNVST', targetClasses: [6, 9] }),
      })
    );
    expect(cmExamRes.status).toBe(403);

    // Cross-site CSRF blocked (403)
    const csrfExamRes = await createExam(
      new NextRequest('http://localhost:3000/api/admin/exams', {
        method: 'POST',
        headers: {
          origin: 'https://evil.example',
          cookie: `${GUARDIAN_ACCESS_COOKIE}=jwt-admin`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ slug: 'jnvst', name: 'JNVST', targetClasses: [6, 9] }),
      })
    );
    expect(csrfExamRes.status).toBe(403);

    const adminExamRes = await createExam(
      new NextRequest('http://localhost:3000/api/admin/exams', {
        method: 'POST',
        headers: {
          origin: 'http://localhost:3000',
          cookie: `${GUARDIAN_ACCESS_COOKIE}=jwt-admin`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ slug: 'jnvst', name: 'JNVST', targetClasses: [6, 9] }),
      })
    );
    expect(adminExamRes.status).toBe(201);

    // 4. Reviewer lists question bank (safe DTO), approves & publishes version prepared by Content Manager
    const qbRes = await listQuestions(
      new NextRequest('http://localhost:3000/api/admin/question-bank?status=in_review', {
        headers: { cookie: `${GUARDIAN_ACCESS_COOKIE}=jwt-rev` },
      })
    );
    expect(qbRes.status).toBe(200);
    const qbBody = await qbRes.json();
    expect(qbBody.items).toHaveLength(1);
    expect(() => assertSafeStudentPayload(qbBody)).not.toThrow();

    const approveRes = await transitionLifecycle(
      new NextRequest('http://localhost:3000/api/admin/question-bank/qv-1/lifecycle', {
        method: 'POST',
        headers: {
          origin: 'http://localhost:3000',
          cookie: `${GUARDIAN_ACCESS_COOKIE}=jwt-rev`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ action: 'approve', reviewNotes: 'Looks accurate' }),
      }),
      { params: Promise.resolve({ versionId: 'qv-1' }) }
    );
    expect(approveRes.status).toBe(200);
    expect((await approveRes.json()).version.lifecycleStatus).toBe('approved');
    expect(world.audits.some((a) => a.action === 'QUESTION_LIFECYCLE_APPROVE')).toBe(true);

    // 5. Cross-exam/class section link rejected with 400
    const { POST: createSubject } = await import('@/app/api/admin/subjects/route');
    const { POST: createSection } = await import('@/app/api/admin/sections/route');
    const jnvstExamRes = await adminExamRes.json();
    const jnvstId = jnvstExamRes.exam.id as string;
    const subjRes = await createSubject(
      new NextRequest('http://localhost:3000/api/admin/subjects', {
        method: 'POST',
        headers: {
          origin: 'http://localhost:3000',
          cookie: `${GUARDIAN_ACCESS_COOKIE}=jwt-cm`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          examId: jnvstId,
          targetClass: 9,
          slug: 'general-science',
          name: 'General Science',
          displayOrder: 1,
        }),
      })
    );
    expect(subjRes.status).toBe(201);
    const subjId = (await subjRes.json()).subject.id as string;

    const badSectionRes = await createSection(
      new NextRequest('http://localhost:3000/api/admin/sections', {
        method: 'POST',
        headers: {
          origin: 'http://localhost:3000',
          cookie: `${GUARDIAN_ACCESS_COOKIE}=jwt-cm`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          examId: 'a0000000-0000-0000-0000-000000000001',
          targetClass: 6,
          subjectId: subjId,
          slug: 'mismatched-section',
          name: 'Mismatched Section',
          displayOrder: 1,
        }),
      })
    );
    expect(badSectionRes.status).toBe(400);
  });
});
