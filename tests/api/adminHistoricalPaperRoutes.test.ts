import { beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('server-only', () => ({}));
import { NextRequest } from 'next/server';
import { GUARDIAN_ACCESS_COOKIE } from '@/lib/guardianAuthServer';
import { assertSafeStudentPayload } from '@/src/application/dto/serverAssertions';
import { AdminAuthService, type AdminAuthRepository } from '@/src/application/services/adminAuthService';
import {
  AdminHistoricalPaperService,
  type AdminHistoricalPaperRepository,
} from '@/src/application/services/adminHistoricalPaperService';
import {
  AdminConflictError,
  type AdminExamSummary,
  type HistoricalPaperQuestionProvenance,
  type HistoricalPaperRecord,
} from '@/src/domain/admin';

const ADMIN_ID = '88888888-8888-8888-8888-888888888881';
const CM_ID = '88888888-8888-8888-8888-888888888882';
const REVIEWER_ID = '88888888-8888-8888-8888-888888888883';
const GUARDIAN_ID = '88888888-8888-8888-8888-888888888884';

function createPaperWorld() {
  const exams: AdminExamSummary[] = [
    {
      id: 'a0000000-0000-0000-0000-000000000001',
      slug: 'aissee',
      name: 'AISSEE',
      targetClasses: [6, 9],
      createdAt: '2026-12-10T00:00:00.000Z',
    },
  ];
  const papers: HistoricalPaperRecord[] = [];
  const provenanceByPaper = new Map<string, HistoricalPaperQuestionProvenance[]>();

  const authRepo: AdminAuthRepository = {
    async findStaffAccountByExternalSubject(sub) {
      if (sub === 'auth-admin') {
        return {
          id: ADMIN_ID,
          accountType: 'staff',
          accountStatus: 'active',
          displayName: 'Chief Admin',
          roles: ['admin'],
        };
      }
      if (sub === 'auth-cm') {
        return {
          id: CM_ID,
          accountType: 'staff',
          accountStatus: 'active',
          displayName: 'Content Manager',
          roles: ['content_manager'],
        };
      }
      if (sub === 'auth-rev') {
        return {
          id: REVIEWER_ID,
          accountType: 'staff',
          accountStatus: 'active',
          displayName: 'Reviewer',
          roles: ['reviewer'],
        };
      }
      if (sub === 'auth-guard') {
        return {
          id: GUARDIAN_ID,
          accountType: 'guardian',
          accountStatus: 'active',
          displayName: 'Guardian',
          roles: ['guardian'],
        };
      }
      return null;
    },
  };

  const paperRepo: AdminHistoricalPaperRepository = {
    findExamById: async (id) => exams.find((e) => e.id === id) ?? null,
    listHistoricalPapers: async () => [...papers],
    findHistoricalPaperById: async (id) => papers.find((p) => p.id === id) ?? null,
    listPaperQuestionProvenance: async (paperId) => provenanceByPaper.get(paperId) ?? [],
    createHistoricalPaperWithAudit: async (input) => {
      const dup = papers.find(
        (p) =>
          p.lifecycleStatus !== 'archived' &&
          p.examId === input.examId &&
          p.targetClass === input.targetClass &&
          p.year === input.year &&
          (p.sessionLabel ?? '').toLowerCase() === (input.sessionLabel ?? '').toLowerCase() &&
          (p.paperSetCode ?? '').toLowerCase() === (input.paperSetCode ?? '').toLowerCase() &&
          p.languageCode === input.languageCode
      );
      if (dup) {
        throw new AdminConflictError('Duplicate historical paper metadata exists.');
      }
      const created: HistoricalPaperRecord = {
        id: `b1000000-0000-0000-0000-00000000000${papers.length + 1}`,
        examId: input.examId,
        examSlug: 'aissee',
        examName: 'AISSEE',
        targetClass: input.targetClass,
        title: input.title,
        year: input.year,
        sessionLabel: input.sessionLabel,
        paperSetCode: input.paperSetCode,
        languageCode: input.languageCode,
        officialSource: input.officialSource,
        officialSourceUrl: input.officialSourceUrl,
        provenanceNotes: input.provenanceNotes,
        sourceChecksumSha256: input.sourceChecksumSha256,
        originProvenanceType: 'OFFICIAL_ARCHIVE',
        paperOrigin: 'HISTORICAL_OFFICIAL',
        durationMinutes: input.durationMinutes,
        totalMarks: input.totalMarks,
        sections: input.sections,
        lifecycleStatus: 'draft',
        isPublished: false,
        preparedBy: input.actorUserId,
        reviewedBy: null,
        approvedBy: null,
        publishedBy: null,
        archivedBy: null,
        reviewNotes: null,
        submittedForReviewAt: null,
        approvedAt: null,
        publishedAt: null,
        archivedAt: null,
        createdAt: '2026-12-13T05:00:00.000Z',
        updatedAt: '2026-12-13T05:00:00.000Z',
        questionCount: 0,
      };
      papers.push(created);
      return created;
    },
    updateHistoricalPaperWithAudit: async (input) => {
      const idx = papers.findIndex((p) => p.id === input.paperId);
      const curr = papers[idx]!;
      if (curr.updatedAt !== input.expectedUpdatedAt) {
        throw new AdminConflictError('Concurrent paper update conflict.');
      }
      const updated: HistoricalPaperRecord = {
        ...curr,
        title: input.title,
        officialSource: input.officialSource,
        officialSourceUrl: input.officialSourceUrl,
        provenanceNotes: input.provenanceNotes,
        updatedAt: '2026-12-13T05:05:00.000Z',
      };
      papers[idx] = updated;
      return updated;
    },
    applyHistoricalPaperLifecycleTransitionWithAudit: async (transition) => {
      const idx = papers.findIndex((p) => p.id === transition.paperId);
      const curr = papers[idx]!;
      if (curr.lifecycleStatus !== transition.previousStatus) {
        throw new AdminConflictError('Concurrent lifecycle conflict.');
      }
      const updated: HistoricalPaperRecord = {
        ...curr,
        lifecycleStatus: transition.nextStatus,
        isPublished: transition.nextStatus === 'published',
        reviewedBy: transition.reviewedBy,
        approvedBy: transition.approvedBy,
        publishedBy: transition.publishedBy,
        archivedBy: transition.archivedBy,
        reviewNotes: transition.reviewNotes,
        submittedForReviewAt: transition.submittedForReviewAt,
        approvedAt: transition.approvedAt,
        publishedAt: transition.publishedAt,
        archivedAt: transition.archivedAt,
        updatedAt: '2026-12-13T05:10:00.000Z',
      };
      papers[idx] = updated;
      return updated;
    },
    linkQuestionToHistoricalPaperWithAudit: async (input) => {
      const existing = provenanceByPaper.get(input.paperId) ?? [];
      const item: HistoricalPaperQuestionProvenance = {
        questionId: input.questionId,
        latestVersionId: 'qv-linked-1',
        questionNumber: input.questionNumber,
        sectionName: 'Mathematics',
        questionText: 'Linked historical stem',
        originSource: 'MANUAL_AUTHORED',
        originYear: 2024,
        lifecycleStatus: 'draft',
        versionNumber: 1,
      };
      provenanceByPaper.set(input.paperId, [...existing, item]);
      return item;
    },
  };

  return {
    exams,
    adminAuthService: new AdminAuthService(authRepo),
    adminHistoricalPaperService: new AdminHistoricalPaperService(
      paperRepo,
      () => '2026-12-13T05:00:00.000Z'
    ),
  };
}

let world = createPaperWorld();

const userByToken = new Map<string, { id: string; email: string; email_confirmed_at: string }>([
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
  createAdminHistoricalPaperService: () => world.adminHistoricalPaperService,
}));

describe('Phase 2.9 Admin Historical Paper API routes (TDD)', () => {
  beforeEach(() => {
    world = createPaperWorld();
  });

  it('enforces RBAC, actor derivation, CSRF, lifecycle conflicts, and key-free DTOs', async () => {
    const { GET: listPapers, POST: createPaper } = await import('@/app/api/admin/papers/route');
    const { GET: getPaper, PATCH: updatePaper } = await import(
      '@/app/api/admin/papers/[paperId]/route'
    );
    const { POST: transitionPaper } = await import(
      '@/app/api/admin/papers/[paperId]/lifecycle/route'
    );
    const { POST: linkQuestion } = await import(
      '@/app/api/admin/papers/[paperId]/questions/route'
    );

    const payload = {
      examId: world.exams[0]!.id,
      targetClass: 6,
      title: 'AISSEE 2023 Official Paper - Class 6',
      year: 2023,
      sessionLabel: 'Annual',
      paperSetCode: 'Set A',
      languageCode: 'en',
      officialSource: 'NTA Official Portal',
      officialSourceUrl: 'https://exams.nta.ac.in/AISSEE/',
      provenanceNotes: 'Verified official archive reference',
      durationMinutes: 150,
      totalMarks: 300,
      sections: ['Mathematics', 'Intelligence', 'Language', 'General Knowledge'],
      // Spoofing attempts must be ignored cleanly
      preparedBy: REVIEWER_ID,
      actorUserId: REVIEWER_ID,
      lifecycleStatus: 'published',
      isPublished: true,
    };

    const unauthRes = await listPapers(new NextRequest('http://localhost:3000/api/admin/papers'));
    expect(unauthRes.status).toBe(401);

    const guardRes = await createPaper(
      new NextRequest('http://localhost:3000/api/admin/papers', {
        method: 'POST',
        headers: {
          origin: 'http://localhost:3000',
          cookie: `${GUARDIAN_ACCESS_COOKIE}=jwt-guard`,
          'content-type': 'application/json',
        },
        body: JSON.stringify(payload),
      })
    );
    expect(guardRes.status).toBe(403);

    const csrfRes = await createPaper(
      new NextRequest('http://localhost:3000/api/admin/papers', {
        method: 'POST',
        headers: {
          origin: 'https://evil.example',
          cookie: `${GUARDIAN_ACCESS_COOKIE}=jwt-cm`,
          'content-type': 'application/json',
        },
        body: JSON.stringify(payload),
      })
    );
    expect(csrfRes.status).toBe(403);

    const revCreateRes = await createPaper(
      new NextRequest('http://localhost:3000/api/admin/papers', {
        method: 'POST',
        headers: {
          origin: 'http://localhost:3000',
          cookie: `${GUARDIAN_ACCESS_COOKIE}=jwt-rev`,
          'content-type': 'application/json',
        },
        body: JSON.stringify(payload),
      })
    );
    expect(revCreateRes.status).toBe(403);

    // Content manager creates draft paper; preparedBy comes strictly from session (CM_ID)
    const createRes = await createPaper(
      new NextRequest('http://localhost:3000/api/admin/papers', {
        method: 'POST',
        headers: {
          origin: 'http://localhost:3000',
          cookie: `${GUARDIAN_ACCESS_COOKIE}=jwt-cm`,
          'content-type': 'application/json',
        },
        body: JSON.stringify(payload),
      })
    );
    expect(createRes.status).toBe(201);
    const createdBody = await createRes.json();
    expect(createdBody.paper.preparedBy).toBe(CM_ID);
    expect(createdBody.paper.lifecycleStatus).toBe('draft');
    expect(createdBody.paper.isPublished).toBe(false);
    expect(() => assertSafeStudentPayload(createdBody)).not.toThrow();

    const paperId = createdBody.paper.id as string;

    // Duplicate registration -> 409 Conflict
    const dupRes = await createPaper(
      new NextRequest('http://localhost:3000/api/admin/papers', {
        method: 'POST',
        headers: {
          origin: 'http://localhost:3000',
          cookie: `${GUARDIAN_ACCESS_COOKIE}=jwt-cm`,
          'content-type': 'application/json',
        },
        body: JSON.stringify(payload),
      })
    );
    expect(dupRes.status).toBe(409);

    // Link historical question provenance while paper is draft
    const linkRes = await linkQuestion(
      new NextRequest(`http://localhost:3000/api/admin/papers/${paperId}/questions`, {
        method: 'POST',
        headers: {
          origin: 'http://localhost:3000',
          cookie: `${GUARDIAN_ACCESS_COOKIE}=jwt-cm`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ questionId: 'q-100', questionNumber: 1 }),
      }),
      { params: Promise.resolve({ paperId }) }
    );
    expect(linkRes.status).toBe(201);

    // Submit -> Approve -> Publish
    await transitionPaper(
      new NextRequest(`http://localhost:3000/api/admin/papers/${paperId}/lifecycle`, {
        method: 'POST',
        headers: {
          origin: 'http://localhost:3000',
          cookie: `${GUARDIAN_ACCESS_COOKIE}=jwt-cm`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ action: 'submit_for_review', expectedStatus: 'draft' }),
      }),
      { params: Promise.resolve({ paperId }) }
    );

    const [revApproveA, revApproveB] = await Promise.all([
      transitionPaper(
        new NextRequest(`http://localhost:3000/api/admin/papers/${paperId}/lifecycle`, {
          method: 'POST',
          headers: {
            origin: 'http://localhost:3000',
            cookie: `${GUARDIAN_ACCESS_COOKIE}=jwt-rev`,
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            action: 'approve',
            expectedStatus: 'in_review',
            reviewNotes: 'Approved A',
          }),
        }),
        { params: Promise.resolve({ paperId }) }
      ),
      transitionPaper(
        new NextRequest(`http://localhost:3000/api/admin/papers/${paperId}/lifecycle`, {
          method: 'POST',
          headers: {
            origin: 'http://localhost:3000',
            cookie: `${GUARDIAN_ACCESS_COOKIE}=jwt-admin`,
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            action: 'reject',
            expectedStatus: 'in_review',
            reviewNotes: 'Competing reject B',
          }),
        }),
        { params: Promise.resolve({ paperId }) }
      ),
    ]);
    expect([revApproveA.status, revApproveB.status].sort()).toEqual([200, 409]);

    const pubRes = await transitionPaper(
      new NextRequest(`http://localhost:3000/api/admin/papers/${paperId}/lifecycle`, {
        method: 'POST',
        headers: {
          origin: 'http://localhost:3000',
          cookie: `${GUARDIAN_ACCESS_COOKIE}=jwt-rev`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ action: 'publish', expectedStatus: 'approved' }),
      }),
      { params: Promise.resolve({ paperId }) }
    );
    expect(pubRes.status).toBe(200);
    const pubBody = await pubRes.json();
    expect(pubBody.paper.isPublished).toBe(true);

    // Published paper rejects direct PATCH metadata mutation (422)
    const mutatePubRes = await updatePaper(
      new NextRequest(`http://localhost:3000/api/admin/papers/${paperId}`, {
        method: 'PATCH',
        headers: {
          origin: 'http://localhost:3000',
          cookie: `${GUARDIAN_ACCESS_COOKIE}=jwt-admin`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          ...payload,
          expectedUpdatedAt: pubBody.paper.updatedAt,
          title: 'Illegal published mutation',
        }),
      }),
      { params: Promise.resolve({ paperId }) }
    );
    expect(mutatePubRes.status).toBe(422);

    // Detail retrieval safe for reviewers, zero answer keys leaked
    const detailRes = await getPaper(
      new NextRequest(`http://localhost:3000/api/admin/papers/${paperId}`, {
        headers: { cookie: `${GUARDIAN_ACCESS_COOKIE}=jwt-rev` },
      }),
      { params: Promise.resolve({ paperId }) }
    );
    expect(detailRes.status).toBe(200);
    const detailBody = await detailRes.json();
    expect(detailBody.questions).toHaveLength(1);
    expect(() => assertSafeStudentPayload(detailBody)).not.toThrow();
  });
});
