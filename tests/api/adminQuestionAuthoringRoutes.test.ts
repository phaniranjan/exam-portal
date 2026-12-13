import { beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('server-only', () => ({}));
import { NextRequest } from 'next/server';
import { GUARDIAN_ACCESS_COOKIE } from '@/lib/guardianAuthServer';
import { assertSafeStudentPayload } from '@/src/application/dto/serverAssertions';
import { AdminAuthoringService } from '@/src/application/services/adminAuthoringService';
import { AdminAuthService, type AdminAuthRepository } from '@/src/application/services/adminAuthService';
import {
  AdminFoundationService,
  type AdminFoundationRepository,
} from '@/src/application/services/adminFoundationService';
import {
  AdminConflictError,
  type AdminAuditLogInput,
  type AdminExamSectionSummary,
  type AdminExamSummary,
  type AdminSubjectSummary,
  type QuestionVersionRecord,
} from '@/src/domain/admin';
import type { AdminQuestionAnswerKeyDto } from '@/src/application/dto/admin';

const ADMIN_ID = '88888888-8888-8888-8888-888888888881';
const CM_ID = '88888888-8888-8888-8888-888888888882';
const REVIEWER_ID = '88888888-8888-8888-8888-888888888883';
const GUARDIAN_ID = '88888888-8888-8888-8888-888888888884';

function createAuthoringWorld() {
  const exams: AdminExamSummary[] = [
    {
      id: 'a0000000-0000-0000-0000-000000000001',
      slug: 'aissee',
      name: 'AISSEE',
      targetClasses: [6, 9],
      createdAt: '2026-12-10T00:00:00.000Z',
    },
  ];
  const subjects: AdminSubjectSummary[] = [
    {
      id: 'b1000000-0000-0000-0000-000000000001',
      examId: exams[0]!.id,
      targetClass: 6,
      slug: 'mathematics',
      name: 'Mathematics',
      displayOrder: 1,
      isActive: true,
      createdAt: '2026-12-10T00:00:00.000Z',
    },
  ];
  const sections: AdminExamSectionSummary[] = [
    {
      id: 'c1000000-0000-0000-0000-000000000001',
      examId: exams[0]!.id,
      targetClass: 6,
      subjectId: subjects[0]!.id,
      slug: 'mathematics',
      name: 'Mathematics',
      displayOrder: 1,
      defaultQuestionCount: 50,
      defaultMarksPerQuestion: 3,
      isActive: true,
      createdAt: '2026-12-10T00:00:00.000Z',
    },
  ];

  const entries: Array<{ version: QuestionVersionRecord; answerKey: AdminQuestionAnswerKeyDto }> =
    [];
  const audits: AdminAuditLogInput[] = [];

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
          displayName: 'Author CM',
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
          displayName: 'Parent',
          roles: ['guardian'],
        };
      }
      return null;
    },
  };

  const foundationRepo: AdminFoundationRepository = {
    listExams: async () => exams,
    findExamById: async (id) => exams.find((e) => e.id === id) ?? null,
    createExamWithAudit: vi.fn(),
    updateExamTargetClassesWithAudit: vi.fn(),
    listSubjects: async () => subjects,
    findSubjectById: async (id) => subjects.find((s) => s.id === id) ?? null,
    createSubjectWithAudit: vi.fn(),
    setSubjectActiveWithAudit: vi.fn(),
    listExamSections: async () => sections,
    createExamSectionWithAudit: vi.fn(),
    setExamSectionActiveWithAudit: vi.fn(),
    listQuestionVersions: async () => entries.map((e) => e.version),
    findQuestionVersionById: async (id) =>
      entries.find((e) => e.version.id === id)?.version ?? null,
    applyQuestionLifecycleTransitionWithAudit: async (transition, audit) => {
      const idx = entries.findIndex((e) => e.version.id === transition.versionId);
      const curr = entries[idx]!;
      const updatedVersion: QuestionVersionRecord = {
        ...curr.version,
        lifecycleStatus: transition.nextStatus,
        reviewedBy: transition.reviewedBy,
        approvedBy: transition.approvedBy,
        publishedBy: transition.publishedBy,
        reviewNotes: transition.reviewNotes,
        submittedForReviewAt: transition.submittedForReviewAt,
        approvedAt: transition.approvedAt,
        publishedAt: transition.publishedAt,
        retiredAt: transition.retiredAt,
      };
      const updatedKey: AdminQuestionAnswerKeyDto = {
        ...curr.answerKey,
        isCurrent: transition.nextStatus === 'published' ? true : curr.answerKey.isCurrent,
      };
      entries[idx] = { version: updatedVersion, answerKey: updatedKey };
      audits.push(audit);
      return updatedVersion;
    },
    listRecentAuditLogs: async () => [],
  };

  const authoringRepo = {
    findExamById: async (id: string) => exams.find((e) => e.id === id) ?? null,
    findSubjectById: async (id: string) => subjects.find((s) => s.id === id) ?? null,
    findExamSectionById: async (id: string) => sections.find((s) => s.id === id) ?? null,
    createQuestionWithAnswerKeyAndAudit: async (input: {
      actorUserId: string;
      actorRole: 'admin' | 'content_manager';
      examId: string;
      targetClass: 6 | 9;
      subjectId: string;
      sectionId: string;
      topicLabel: string | null;
      difficulty: 'easy' | 'medium' | 'difficult';
      questionText: string;
      options: Readonly<Record<string, string>>;
      correctOption: string;
      marks: number;
      negativeMarks: number;
      explanation: string | null;
      diagramUrl: string | null;
      originYear: number | null;
    }) => {
      const version: QuestionVersionRecord = {
        id: 'd1000000-0000-0000-0000-000000000001',
        questionId: 'q1000000-0000-0000-0000-000000000001',
        versionNumber: 1,
        examId: input.examId,
        examSlug: 'aissee',
        examName: 'AISSEE',
        targetClass: input.targetClass,
        subjectId: input.subjectId,
        subjectName: 'Mathematics',
        sectionId: input.sectionId,
        sectionName: 'Mathematics',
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
      const answerKey: AdminQuestionAnswerKeyDto = {
        id: 'k1000000-0000-0000-0000-000000000001',
        questionVersionId: version.id,
        revisionNumber: 1,
        isCurrent: false,
        correctOption: input.correctOption,
        marks: input.marks,
        negativeMarks: input.negativeMarks,
        explanation: input.explanation,
      };
      entries.push({ version, answerKey });
      audits.push({
        actorUserId: input.actorUserId,
        actorRole: input.actorRole,
        action: 'QUESTION_CREATED',
        targetType: 'question_version',
        targetId: version.id,
        metadata: { versionNumber: 1 },
      });
      return { version, answerKey };
    },
    getQuestionAuthoringHistory: async (questionId: string) =>
      entries
        .filter((e) => e.version.questionId === questionId)
        .sort((a, b) => b.version.versionNumber - a.version.versionNumber),
    createQuestionVersionWithAnswerKeyAndAudit: async (input: {
      actorUserId: string;
      actorRole: 'admin' | 'content_manager';
      questionId: string;
      baseVersionId: string;
      expectedLatestVersionNumber?: number;
      examId: string;
      targetClass: 6 | 9;
      subjectId: string;
      sectionId: string;
      topicLabel: string | null;
      difficulty: 'easy' | 'medium' | 'difficult';
      questionText: string;
      options: Readonly<Record<string, string>>;
      correctOption: string;
      marks: number;
      negativeMarks: number;
      explanation: string | null;
      diagramUrl: string | null;
      originYear: number | null;
    }) => {
      const sameQ = entries.filter((e) => e.version.questionId === input.questionId);
      const maxVer = Math.max(...sameQ.map((e) => e.version.versionNumber));
      if (
        input.expectedLatestVersionNumber !== undefined &&
        maxVer !== input.expectedLatestVersionNumber
      ) {
        throw new AdminConflictError('Concurrent edit detected.');
      }
      const nextNum = maxVer + 1;
      const version: QuestionVersionRecord = {
        ...sameQ[0]!.version,
        id: `d1000000-0000-0000-0000-00000000000${nextNum}`,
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
      const answerKey: AdminQuestionAnswerKeyDto = {
        id: `k1000000-0000-0000-0000-00000000000${nextNum}`,
        questionVersionId: version.id,
        revisionNumber: nextNum,
        isCurrent: false,
        correctOption: input.correctOption,
        marks: input.marks,
        negativeMarks: input.negativeMarks,
        explanation: input.explanation,
      };
      entries.push({ version, answerKey });
      return { version, answerKey };
    },
  };

  return {
    exams,
    subjects,
    sections,
    audits,
    adminAuthService: new AdminAuthService(authRepo),
    adminFoundationService: new AdminFoundationService(foundationRepo),
    adminAuthoringService: new AdminAuthoringService(authoringRepo),
  };
}

let world = createAuthoringWorld();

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
  createAdminFoundationService: () => world.adminFoundationService,
  createAdminAuthoringService: () => world.adminAuthoringService,
}));

describe('Phase 2.8 Admin Question Authoring & Versioning API routes (TDD)', () => {
  beforeEach(() => {
    world = createAuthoringWorld();
  });

  it('enforces RBAC, rejects actor spoofing, supports full versioning + lifecycle, and keeps list DTOs key-free', async () => {
    const { POST: createQuestion } = await import('@/app/api/admin/questions/route');
    const { GET: getQuestionDetail } = await import(
      '@/app/api/admin/questions/[questionId]/route'
    );
    const { POST: createVersion } = await import(
      '@/app/api/admin/questions/[questionId]/versions/route'
    );
    const { GET: listQuestionBank } = await import('@/app/api/admin/question-bank/route');
    const { POST: transitionLifecycle } = await import(
      '@/app/api/admin/question-bank/[versionId]/lifecycle/route'
    );

    const payload = {
      examId: world.exams[0]!.id,
      targetClass: 6,
      subjectId: world.subjects[0]!.id,
      sectionId: world.sections[0]!.id,
      topicLabel: 'Fractions',
      difficulty: 'medium',
      questionText: 'Compute $1/2 + 1/3$.',
      options: { A: '5/6', B: '2/5', C: '1/6', D: '1' },
      correctOption: 'A',
      marks: 3,
      negativeMarks: 0,
      explanation: 'Common denominator 6 yields 3/6 + 2/6 = 5/6.',
      // Spoofing attempt in request body must be ignored cleanly
      preparedBy: REVIEWER_ID,
      actorUserId: REVIEWER_ID,
      roles: ['admin'],
    };

    // Unauthenticated & Guardian denied
    const unauthRes = await createQuestion(
      new NextRequest('http://localhost:3000/api/admin/questions', {
        method: 'POST',
        headers: { origin: 'http://localhost:3000', 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      })
    );
    expect(unauthRes.status).toBe(401);

    const guardRes = await createQuestion(
      new NextRequest('http://localhost:3000/api/admin/questions', {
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

    // Reviewer cannot author (403)
    const revCreateRes = await createQuestion(
      new NextRequest('http://localhost:3000/api/admin/questions', {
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

    // Content Manager authors v1 -> 201, preparedBy derived strictly from session (CM_ID)
    const cmCreateRes = await createQuestion(
      new NextRequest('http://localhost:3000/api/admin/questions', {
        method: 'POST',
        headers: {
          origin: 'http://localhost:3000',
          cookie: `${GUARDIAN_ACCESS_COOKIE}=jwt-cm`,
          'content-type': 'application/json',
        },
        body: JSON.stringify(payload),
      })
    );
    expect(cmCreateRes.status).toBe(201);
    const createdBody = await cmCreateRes.json();
    expect(createdBody.version.preparedBy).toBe(CM_ID);
    expect(createdBody.version.lifecycleStatus).toBe('draft');
    expect(createdBody.answerKey.correctOption).toBe('A');
    expect(createdBody.answerKey.isCurrent).toBe(false);

    const questionId = createdBody.version.questionId as string;
    const v1Id = createdBody.version.id as string;

    // Question Bank listing DTO MUST remain strictly answer-key free!
    const bankRes = await listQuestionBank(
      new NextRequest('http://localhost:3000/api/admin/question-bank', {
        headers: { cookie: `${GUARDIAN_ACCESS_COOKIE}=jwt-rev` },
      })
    );
    expect(bankRes.status).toBe(200);
    const bankBody = await bankRes.json();
    expect(() => assertSafeStudentPayload(bankBody)).not.toThrow();

    // Lifecycle integration: CM submits -> Reviewer approves & publishes v1
    await transitionLifecycle(
      new NextRequest(`http://localhost:3000/api/admin/question-bank/${v1Id}/lifecycle`, {
        method: 'POST',
        headers: {
          origin: 'http://localhost:3000',
          cookie: `${GUARDIAN_ACCESS_COOKIE}=jwt-cm`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ action: 'submit_for_review' }),
      }),
      { params: Promise.resolve({ versionId: v1Id }) }
    );
    await transitionLifecycle(
      new NextRequest(`http://localhost:3000/api/admin/question-bank/${v1Id}/lifecycle`, {
        method: 'POST',
        headers: {
          origin: 'http://localhost:3000',
          cookie: `${GUARDIAN_ACCESS_COOKIE}=jwt-rev`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ action: 'approve', reviewNotes: 'Verified solution' }),
      }),
      { params: Promise.resolve({ versionId: v1Id }) }
    );
    const pubRes = await transitionLifecycle(
      new NextRequest(`http://localhost:3000/api/admin/question-bank/${v1Id}/lifecycle`, {
        method: 'POST',
        headers: {
          origin: 'http://localhost:3000',
          cookie: `${GUARDIAN_ACCESS_COOKIE}=jwt-rev`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ action: 'publish' }),
      }),
      { params: Promise.resolve({ versionId: v1Id }) }
    );
    expect(pubRes.status).toBe(200);

    // Edit creates v2 draft while preserving published v1
    const v2Res = await createVersion(
      new NextRequest(`http://localhost:3000/api/admin/questions/${questionId}/versions`, {
        method: 'POST',
        headers: {
          origin: 'http://localhost:3000',
          cookie: `${GUARDIAN_ACCESS_COOKIE}=jwt-admin`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          ...payload,
          baseVersionId: v1Id,
          expectedLatestVersionNumber: 1,
          questionText: 'Compute $1/2 + 1/3$ (clarified wording).',
          correctOption: 'A',
          explanation: 'Clarified step-by-step explanation.',
        }),
      }),
      { params: Promise.resolve({ questionId }) }
    );
    expect(v2Res.status).toBe(201);
    const v2Body = await v2Res.json();
    expect(v2Body.version.versionNumber).toBe(2);
    expect(v2Body.version.lifecycleStatus).toBe('draft');

    // Stale expectedLatestVersionNumber = 1 triggers 409 Conflict
    const conflictRes = await createVersion(
      new NextRequest(`http://localhost:3000/api/admin/questions/${questionId}/versions`, {
        method: 'POST',
        headers: {
          origin: 'http://localhost:3000',
          cookie: `${GUARDIAN_ACCESS_COOKIE}=jwt-cm`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          ...payload,
          baseVersionId: v1Id,
          expectedLatestVersionNumber: 1,
        }),
      }),
      { params: Promise.resolve({ questionId }) }
    );
    expect(conflictRes.status).toBe(409);

    // Missing expectedLatestVersionNumber must fail closed with 400 Bad Request
    const missingExpectedRes = await createVersion(
      new NextRequest(`http://localhost:3000/api/admin/questions/${questionId}/versions`, {
        method: 'POST',
        headers: {
          origin: 'http://localhost:3000',
          cookie: `${GUARDIAN_ACCESS_COOKIE}=jwt-cm`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          ...payload,
          baseVersionId: v1Id,
        }),
      }),
      { params: Promise.resolve({ questionId }) }
    );
    expect(missingExpectedRes.status).toBe(400);

    // Concurrent competing version requests sharing expectedLatestVersionNumber = 2: one 201, one 409
    const [concA, concB] = await Promise.all([
      createVersion(
        new NextRequest(`http://localhost:3000/api/admin/questions/${questionId}/versions`, {
          method: 'POST',
          headers: {
            origin: 'http://localhost:3000',
            cookie: `${GUARDIAN_ACCESS_COOKIE}=jwt-cm`,
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            ...payload,
            baseVersionId: v1Id,
            expectedLatestVersionNumber: 2,
            questionText: 'Concurrent edit A on v2',
          }),
        }),
        { params: Promise.resolve({ questionId }) }
      ),
      createVersion(
        new NextRequest(`http://localhost:3000/api/admin/questions/${questionId}/versions`, {
          method: 'POST',
          headers: {
            origin: 'http://localhost:3000',
            cookie: `${GUARDIAN_ACCESS_COOKIE}=jwt-admin`,
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            ...payload,
            baseVersionId: v1Id,
            expectedLatestVersionNumber: 2,
            questionText: 'Concurrent edit B on v2',
          }),
        }),
        { params: Promise.resolve({ questionId }) }
      ),
    ]);
    expect([concA.status, concB.status].sort()).toEqual([201, 409]);

    // Authorized staff retrieves detail with full version history & protected answer keys
    const detailRes = await getQuestionDetail(
      new NextRequest(`http://localhost:3000/api/admin/questions/${questionId}`, {
        headers: { cookie: `${GUARDIAN_ACCESS_COOKIE}=jwt-rev` },
      }),
      { params: Promise.resolve({ questionId }) }
    );
    expect(detailRes.status).toBe(200);
    const detailBody = await detailRes.json();
    expect(detailBody.versions).toHaveLength(3);

    // Guardian cannot access staff question detail (403)
    const guardDetailRes = await getQuestionDetail(
      new NextRequest(`http://localhost:3000/api/admin/questions/${questionId}`, {
        headers: { cookie: `${GUARDIAN_ACCESS_COOKIE}=jwt-guard` },
      }),
      { params: Promise.resolve({ questionId }) }
    );
    expect(guardDetailRes.status).toBe(403);

    // Public/student exam bundle mapping & Question Bank list never include answer keys or explanations
    const { toPublicExamPaperBundle } = await import('@/src/application/dto/exam');
    const taintedQuestionRow = {
      id: questionId,
      paper_id: 'paper-1',
      passage_id: null,
      section: 'Mathematics',
      question_number: 1,
      question_text: createdBody.version.questionText,
      diagram_url: null,
      options: createdBody.version.options,
      correct_option: 'A',
      marks: 3,
      negative_marks: 0,
      explanation: 'Secret solution explanation',
      created_at: '2026-12-12T08:00:00.000Z',
    };
    const studentBundle = toPublicExamPaperBundle({
      paper: {
        id: 'paper-1',
        exam_id: world.exams[0]!.id,
        title: 'AISSEE Test',
        year: 2024,
        target_class: 6,
        duration_minutes: 150,
        total_marks: 300,
        sections: ['Mathematics'],
        is_published: true,
        created_at: '2026-12-10T00:00:00.000Z',
      },
      questions: [
        taintedQuestionRow as unknown as Parameters<typeof toPublicExamPaperBundle>[0]['questions'][number],
      ],
      passages: [],
      exam: null,
    });
    expect(() => assertSafeStudentPayload(studentBundle)).not.toThrow();
  });
});
