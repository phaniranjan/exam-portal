import { beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('server-only', () => ({}));
import { NextRequest } from 'next/server';
import { GUARDIAN_ACCESS_COOKIE } from '@/lib/guardianAuthServer';
import type { AdminMockPaperQuestionItemDto } from '@/src/application/dto/admin';
import { assertSafeStudentPayload } from '@/src/application/dto/serverAssertions';
import { AdminAuthService, type AdminAuthRepository } from '@/src/application/services/adminAuthService';
import {
  AdminMockService,
  type AdminMockRepository,
} from '@/src/application/services/adminMockService';
import { AdminConflictError, type AdminExamSummary } from '@/src/domain/admin';
import type {
  GeneratedMockPaperRecord,
  GeneratedPaperRunRecord,
  MockBlueprintRecord,
  MockCandidateQuestion,
} from '@/src/domain/admin/mocks';

const ADMIN_ID = '99999999-9999-9999-9999-999999999901';
const CM_ID = '99999999-9999-9999-9999-999999999902';
const REVIEWER_ID = '99999999-9999-9999-9999-999999999903';
const GUARDIAN_ID = '99999999-9999-9999-9999-999999999904';
const EXAM_ID = 'a0000000-0000-0000-0000-000000000001';

function makeCandidate(
  index: number,
  difficulty: 'easy' | 'medium' | 'difficult'
): MockCandidateQuestion {
  return {
    questionId: `q0000000-0000-0000-0000-0000000000${String(index).padStart(2, '0')}`,
    questionVersionId: `qv000000-0000-0000-0000-0000000000${String(index).padStart(2, '0')}`,
    versionNumber: 1,
    examId: EXAM_ID,
    targetClass: 6,
    subjectId: null,
    sectionId: null,
    sectionName: 'Mathematics',
    topicLabel: 'Algebra',
    difficulty,
    lifecycleStatus: 'published',
    isMockEligible: true,
    hasApprovedCurrentAnswerKey: true,
    questionText: `Published question stem ${index}`,
    options: { A: '1', B: '2', C: '3', D: '4' },
  };
}

function createMockWorld() {
  const exams: AdminExamSummary[] = [
    {
      id: EXAM_ID,
      slug: 'aissee',
      name: 'AISSEE',
      targetClasses: [6, 9],
      createdAt: '2026-12-10T00:00:00.000Z',
    },
  ];
  const blueprints: MockBlueprintRecord[] = [];
  const candidates: MockCandidateQuestion[] = [makeCandidate(1, 'easy')];
  const papers: GeneratedMockPaperRecord[] = [];
  const runs: GeneratedPaperRunRecord[] = [];
  const paperQuestions = new Map<string, AdminMockPaperQuestionItemDto[]>();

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

  const mockRepo: AdminMockRepository = {
    findExamById: async (id) => exams.find((e) => e.id === id) ?? null,
    listBlueprints: async () => [...blueprints],
    findBlueprintById: async (id) => blueprints.find((b) => b.id === id) ?? null,
    upsertBlueprintWithAudit: async ({ blueprintId, actorUserId, normalized }) => {
      if (blueprintId) {
        const idx = blueprints.findIndex((b) => b.id === blueprintId);
        if (idx >= 0) {
          const updated: MockBlueprintRecord = {
            ...blueprints[idx]!,
            ...normalized,
            blueprintVersion: blueprints[idx]!.blueprintVersion + 1,
            updatedBy: actorUserId,
            updatedAt: '2026-12-13T08:05:00.000Z',
          };
          blueprints[idx] = updated;
          return updated;
        }
      }
      const created: MockBlueprintRecord = {
        ...normalized,
        id: `bp000000-0000-0000-0000-00000000000${blueprints.length + 1}`,
        blueprintVersion: 1,
        createdBy: actorUserId,
        updatedBy: actorUserId,
        createdAt: '2026-12-13T08:00:00.000Z',
        updatedAt: '2026-12-13T08:00:00.000Z',
      };
      blueprints.push(created);
      return created;
    },
    listEligibleMockCandidates: async () => [...candidates],
    listRecentUsedQuestionIds: async () => [],
    recordShortfallRunWithAudit: async (input) => {
      const bp = blueprints.find((b) => b.id === input.blueprintId)!;
      const run: GeneratedPaperRunRecord = {
        id: `run00000-0000-0000-0000-00000000000${runs.length + 1}`,
        blueprintId: bp.id,
        blueprintVersion: bp.blueprintVersion,
        paperId: null,
        examId: bp.examId,
        targetClass: bp.targetClass,
        status: 'FAILED_SHORTFALL',
        requestedQuestionCount: bp.totalQuestions,
        selectedQuestionCount: input.selectedCount,
        randomSeed: input.seed,
        shortfallDiagnostics: input.diagnostics,
        generatedBy: input.actorUserId,
        createdAt: '2026-12-13T08:10:00.000Z',
      };
      runs.push(run);
      return run;
    },
    createGeneratedMockWithRunAndAudit: async (input) => {
      const bp = blueprints.find((b) => b.id === input.blueprintId)!;
      const paperId = `mp000000-0000-0000-0000-00000000000${papers.length + 1}`;
      const paper: GeneratedMockPaperRecord = {
        id: paperId,
        blueprintId: bp.id,
        blueprintVersion: bp.blueprintVersion,
        examId: bp.examId,
        examSlug: 'aissee',
        examName: 'AISSEE',
        title: input.title,
        year: input.year,
        targetClass: bp.targetClass,
        durationMinutes: bp.durationMinutes,
        totalMarks: bp.totalMarks,
        sections: bp.sectionsConfig.map((s) => s.sectionName),
        languageCode: bp.languageCode,
        shuffleQuestions: bp.shuffleQuestions,
        shuffleOptions: bp.shuffleOptions,
        negativeMarkingEnabled: bp.negativeMarkingEnabled,
        lifecycleStatus: 'draft',
        isPublished: false,
        isStudentVisible: false,
        preparedBy: input.actorUserId,
        reviewedBy: null,
        approvedBy: null,
        publishedBy: null,
        reviewNotes: null,
        questionCount: input.selectedQuestions.length,
        createdAt: '2026-12-13T08:15:00.000Z',
        updatedAt: '2026-12-13T08:15:00.000Z',
      };
      papers.push(paper);
      const run: GeneratedPaperRunRecord = {
        id: `run00000-0000-0000-0000-00000000000${runs.length + 1}`,
        blueprintId: bp.id,
        blueprintVersion: bp.blueprintVersion,
        paperId,
        examId: bp.examId,
        targetClass: bp.targetClass,
        status: 'SUCCEEDED',
        requestedQuestionCount: bp.totalQuestions,
        selectedQuestionCount: input.selectedQuestions.length,
        randomSeed: input.seed,
        shortfallDiagnostics: null,
        generatedBy: input.actorUserId,
        createdAt: '2026-12-13T08:15:00.000Z',
      };
      runs.push(run);
      paperQuestions.set(
        paperId,
        input.selectedQuestions.map((sq) => ({
          questionNumber: sq.questionNumber,
          questionId: sq.questionId,
          questionVersionId: sq.questionVersionId,
          versionNumber: 1,
          sectionName: sq.sectionName,
          topicLabel: sq.topicLabel,
          difficulty: sq.difficulty,
          questionText: `Question ${sq.questionNumber}`,
          marks: sq.marks,
          negativeMarks: sq.negativeMarks,
        }))
      );
      return { paper, run };
    },
    listGeneratedMockPapers: async () => [...papers],
    findGeneratedMockPaperDetail: async (paperId) => {
      const paper = papers.find((p) => p.id === paperId);
      if (!paper) return null;
      return {
        paper,
        run: runs.find((r) => r.paperId === paperId) ?? null,
        questions: paperQuestions.get(paperId) ?? [],
      };
    },
    listGeneratedPaperRuns: async () => [...runs],
    transitionGeneratedMockLifecycleWithAudit: async (input) => {
      const idx = papers.findIndex((p) => p.id === input.paperId);
      const curr = papers[idx]!;
      if (curr.lifecycleStatus !== input.expectedPreviousStatus) {
        throw new AdminConflictError('Concurrent lifecycle conflict.');
      }
      const nextMap = {
        submit_for_review: 'in_review',
        approve: 'approved',
        reject: 'rejected',
        return_to_draft: 'draft',
        publish: 'published',
        archive: 'archived',
      } as const;
      const nextStatus = nextMap[input.action];
      const updated: GeneratedMockPaperRecord = {
        ...curr,
        lifecycleStatus: nextStatus,
        isPublished: nextStatus === 'published',
        isStudentVisible: nextStatus === 'published',
        reviewedBy:
          input.action === 'approve' || input.action === 'reject'
            ? input.actorUserId
            : curr.reviewedBy,
        approvedBy: input.action === 'approve' ? input.actorUserId : curr.approvedBy,
        publishedBy: input.action === 'publish' ? input.actorUserId : curr.publishedBy,
        reviewNotes: input.reviewNotes,
        updatedAt: '2026-12-13T08:20:00.000Z',
      };
      papers[idx] = updated;
      return updated;
    },
  };

  return {
    candidates,
    adminAuthService: new AdminAuthService(authRepo),
    adminMockService: new AdminMockService(mockRepo),
  };
}

let world = createMockWorld();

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
  createAdminMockService: () => world.adminMockService,
}));

function makeJsonReq(
  url: string,
  method: 'GET' | 'POST',
  token: string,
  body?: unknown,
  origin = 'http://localhost:3000'
) {
  return new NextRequest(url, {
    method,
    headers: {
      cookie: `${GUARDIAN_ACCESS_COOKIE}=${token}`,
      origin,
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}

describe('Phase 3.1 Admin Mock Generation API routes', () => {
  beforeEach(() => {
    world = createMockWorld();
  });

  it('rejects guardians and cross-origin cookie mutations', async () => {
    const { GET: getOverview } = await import('@/app/api/admin/mocks/route');
    const { POST: upsertBlueprint } = await import('@/app/api/admin/mocks/blueprints/route');

    const forbiddenRes = await getOverview(
      makeJsonReq('http://localhost:3000/api/admin/mocks', 'GET', 'jwt-guard')
    );
    expect(forbiddenRes.status).toBe(403);

    const csrfRes = await upsertBlueprint(
      makeJsonReq(
        'http://localhost:3000/api/admin/mocks/blueprints',
        'POST',
        'jwt-cm',
        { title: 'bad origin' },
        'https://attacker.example.com'
      )
    );
    expect(csrfRes.status).toBe(403);
  });

  it('enforces shortfall diagnostics, draft generation, key-free detail, and four-eyes approval', async () => {
    const { POST: upsertBlueprint } = await import('@/app/api/admin/mocks/blueprints/route');
    const { POST: previewMock } = await import('@/app/api/admin/mocks/preview/route');
    const { POST: generateMock } = await import('@/app/api/admin/mocks/generate/route');
    const { GET: getDetail } = await import('@/app/api/admin/mocks/[paperId]/route');
    const { POST: transitionMock } = await import(
      '@/app/api/admin/mocks/[paperId]/lifecycle/route'
    );

    const bpRes = await upsertBlueprint(
      makeJsonReq('http://localhost:3000/api/admin/mocks/blueprints', 'POST', 'jwt-cm', {
        examId: EXAM_ID,
        targetClass: 6,
        title: 'AISSEE Class 6 Mini Mock',
        totalQuestions: 2,
        durationMinutes: 30,
        marksPerQuestion: 2,
        sectionsConfig: [
          {
            sectionName: 'Mathematics',
            questionCount: 2,
            topicDistribution: [{ topicLabel: 'Algebra', questionCount: 2 }],
          },
        ],
        difficultyDistribution: { easy: 1, medium: 1, difficult: 0 },
      })
    );
    expect(bpRes.status).toBe(200);
    const bpJson = await bpRes.json();
    const blueprintId = bpJson.blueprint.id as string;

    // Preview detects shortfall when only 1 question exists
    const previewShortRes = await previewMock(
      makeJsonReq('http://localhost:3000/api/admin/mocks/preview', 'POST', 'jwt-cm', {
        blueprintId,
        seed: 'seed-1',
      })
    );
    expect(previewShortRes.status).toBe(200);
    const previewShortJson = await previewShortRes.json();
    expect(previewShortJson.ok).toBe(false);
    expect(previewShortJson.diagnostics.missingByDifficulty.length).toBeGreaterThan(0);

    // Generate fails closed with 422 on shortfall
    const failGenRes = await generateMock(
      makeJsonReq('http://localhost:3000/api/admin/mocks/generate', 'POST', 'jwt-cm', {
        blueprintId,
        seed: 'seed-1',
      })
    );
    expect(failGenRes.status).toBe(422);
    const failGenJson = await failGenRes.json();
    expect(failGenJson.run.status).toBe('FAILED_SHORTFALL');
    assertSafeStudentPayload(failGenJson);

    // Add second published medium candidate, then generate succeeds as draft
    world.candidates.push(makeCandidate(2, 'medium'));

    const okGenRes = await generateMock(
      makeJsonReq('http://localhost:3000/api/admin/mocks/generate', 'POST', 'jwt-cm', {
        blueprintId,
        title: 'AISSEE Class 6 Mock #1',
        year: 2026,
        seed: 'seed-2',
      })
    );
    expect(okGenRes.status).toBe(201);
    const okGenJson = await okGenRes.json();
    expect(okGenJson.paper.lifecycleStatus).toBe('draft');
    expect(okGenJson.paper.isPublished).toBe(false);
    assertSafeStudentPayload(okGenJson);

    const paperId = okGenJson.paper.id as string;
    const detailRes = await getDetail(
      makeJsonReq(`http://localhost:3000/api/admin/mocks/${paperId}`, 'GET', 'jwt-cm'),
      { params: Promise.resolve({ paperId }) }
    );
    expect(detailRes.status).toBe(200);
    const detailJson = await detailRes.json();
    expect(detailJson.questions).toHaveLength(2);
    assertSafeStudentPayload(detailJson);

    // Submit for review -> self-approve rejected (409 / 403) -> reviewer approves -> admin publishes
    const submitRes = await transitionMock(
      makeJsonReq(
        `http://localhost:3000/api/admin/mocks/${paperId}/lifecycle`,
        'POST',
        'jwt-cm',
        { action: 'submit_for_review' }
      ),
      { params: Promise.resolve({ paperId }) }
    );
    expect(submitRes.status).toBe(200);

    const selfApproveRes = await transitionMock(
      makeJsonReq(
        `http://localhost:3000/api/admin/mocks/${paperId}/lifecycle`,
        'POST',
        'jwt-cm',
        { action: 'approve' }
      ),
      { params: Promise.resolve({ paperId }) }
    );
    expect([403, 409]).toContain(selfApproveRes.status);

    const revApproveRes = await transitionMock(
      makeJsonReq(
        `http://localhost:3000/api/admin/mocks/${paperId}/lifecycle`,
        'POST',
        'jwt-rev',
        { action: 'approve', reviewNotes: 'Verified questions' }
      ),
      { params: Promise.resolve({ paperId }) }
    );
    expect(revApproveRes.status).toBe(200);
    expect((await revApproveRes.json()).paper.lifecycleStatus).toBe('approved');

    const pubRes = await transitionMock(
      makeJsonReq(
        `http://localhost:3000/api/admin/mocks/${paperId}/lifecycle`,
        'POST',
        'jwt-admin',
        { action: 'publish' }
      ),
      { params: Promise.resolve({ paperId }) }
    );
    expect(pubRes.status).toBe(200);
    const pubJson = await pubRes.json();
    expect(pubJson.paper.lifecycleStatus).toBe('published');
    expect(pubJson.paper.isStudentVisible).toBe(true);
  });
});
