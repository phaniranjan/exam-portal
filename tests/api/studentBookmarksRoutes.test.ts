import { beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('server-only', () => ({}));
import { NextRequest } from 'next/server';
import { STUDENT_SESSION_COOKIE } from '@/lib/studentAuthServer';
import { assertSafeStudentPayload } from '@/src/application/dto/serverAssertions';
import {
  StudentAuthService,
  type StoredStudentAuthBundle,
  type StudentAuthRepository,
} from '@/src/application/services/studentAuthService';
import {
  StudentBookmarksService,
  type PracticeQuestionTarget,
  type StudentBookmarksRepository,
} from '@/src/application/services/studentBookmarksService';
import type { BookmarkEntry } from '@/src/domain/bookmarks';
import { hashSessionToken } from '@/src/infrastructure/auth/sessionTokens';
import type { AuthSession, ConsentRecord, IdentityAccount } from '@/src/domain/identity';

const STUDENT_A_ID = '77777777-7777-7777-7777-777777777771';
const QUESTION_1_ID = 'd0000000-0000-0000-0000-000000000001';
const QUESTION_2_ID = 'd0000000-0000-0000-0000-000000000002';
const PAPER_1_ID = 'b0000000-0000-0000-0000-000000000001';

function createBookmarksRouteWorld() {
  const nowIso = '2026-12-11T17:30:00.000Z';
  const profiles = new Map<string, IdentityAccount>();
  const consents: ConsentRecord[] = [];
  const sessions = new Map<string, AuthSession>();
  const bookmarkStore = new Map<string, BookmarkEntry>();

  profiles.set(STUDENT_A_ID, {
    id: STUDENT_A_ID,
    accountType: 'student',
    authProvider: 'local_pin',
    externalSubjectId: null,
    displayName: 'Aarav',
    targetClass: 6,
    birthYear: 2015,
    accountStatus: 'active',
    createdAt: '2026-12-10T00:00:00.000Z',
    updatedAt: '2026-12-10T00:00:00.000Z',
  });

  consents.push({
    id: 'consent-1',
    studentUserId: STUDENT_A_ID,
    guardianUserId: 'guardian-1',
    consentVersion: 'v1',
    verificationMethod: 'statutory_dpdp_verified',
    legalAssuranceLevel: 'statutory_dpdp_verified',
    consentStatus: 'granted',
    grantedAt: '2026-12-10T00:00:00.000Z',
    withdrawnAt: null,
    withdrawalReason: null,
    evidenceMetadata: {},
  });

  const targets = new Map<string, PracticeQuestionTarget>([
    [
      QUESTION_1_ID,
      { questionId: QUESTION_1_ID, paperId: PAPER_1_ID, isPaperPublished: true },
    ],
    [
      QUESTION_2_ID,
      { questionId: QUESTION_2_ID, paperId: PAPER_1_ID, isPaperPublished: true },
    ],
  ]);

  const authRepo: StudentAuthRepository = {
    async consumeRateLimitTx() {
      return { allowed: true, remainingAttempts: 10, retryAfterSeconds: 0 };
    },
    async setStudentCredentialsTx() {
      throw new Error('unused');
    },
    async guardianUnlockStudentTx() {
      throw new Error('unused');
    },
    async findStudentAuthBundleByUsername(): Promise<StoredStudentAuthBundle | null> {
      return null;
    },
    async recordLoginFailureTx() {},
    async issueStudentSessionTx() {
      throw new Error('unused');
    },
    async validateStudentSessionByHashTx({ tokenHash }) {
      const sess = Array.from(sessions.values()).find((s) => s.tokenHash === tokenHash);
      if (!sess) return null;
      const account = profiles.get(sess.userId)!;
      return {
        session: sess,
        account,
        roles: ['student'],
        consents: consents.filter((c) => c.studentUserId === account.id),
      };
    },
    async rotateStudentSessionTx() {
      throw new Error('unused');
    },
    async revokeStudentSessionByHashTx() {
      return { sessionRevoked: false, alreadyExpiredOrRevoked: false };
    },
  };

  const bookmarksRepo: StudentBookmarksRepository = {
    async listBookmarksForStudent(studentUserId) {
      return Array.from(bookmarkStore.values()).filter((b) => b.userId === studentUserId);
    },
    async listBookmarkedQuestionIdsForPaper(studentUserId, paperId) {
      return Array.from(bookmarkStore.values())
        .filter((b) => b.userId === studentUserId && b.paperId === paperId)
        .map((b) => b.questionId);
    },
    async findPublishedQuestionTarget(questionId) {
      return targets.get(questionId) ?? null;
    },
    async upsertBookmark(studentUserId, questionId) {
      const key = `${studentUserId}:${questionId}`;
      const existing = bookmarkStore.get(key);
      if (existing) {
        return {
          bookmarkId: existing.bookmarkId,
          questionId,
          paperId: existing.paperId,
          bookmarked: true,
          bookmarkedAt: existing.bookmarkedAt,
        };
      }
      const created: BookmarkEntry = {
        bookmarkId: `bm-${bookmarkStore.size + 1}`,
        userId: studentUserId,
        questionId,
        paperId: PAPER_1_ID,
        paperTitle: 'AISSEE 2024 Official Model Paper - Class 6',
        paperYear: 2024,
        targetClass: 6,
        examSlug: 'aissee',
        examName: 'All India Sainik Schools Entrance Examination',
        questionNumber: questionId === QUESTION_1_ID ? 1 : 2,
        section: 'Mathematics',
        questionText: 'Sample KaTeX question stem',
        diagramUrl: null,
        bookmarkedAt: nowIso,
      };
      bookmarkStore.set(key, created);
      return {
        bookmarkId: created.bookmarkId,
        questionId,
        paperId: PAPER_1_ID,
        bookmarked: true,
        bookmarkedAt: created.bookmarkedAt,
      };
    },
    async deleteBookmark(studentUserId, questionId) {
      bookmarkStore.delete(`${studentUserId}:${questionId}`);
      return {
        bookmarkId: null,
        questionId,
        paperId: null,
        bookmarked: false,
        bookmarkedAt: null,
      };
    },
  };

  return {
    profiles,
    sessions,
    studentAuthService: new StudentAuthService(authRepo, { nowProvider: () => nowIso }),
    bookmarksService: new StudentBookmarksService(bookmarksRepo),
  };
}

let world = createBookmarksRouteWorld();

vi.mock('@/lib/supabaseServer', () => ({
  isSupabaseServerConfigured: () => true,
  isServiceRoleConfigured: () => true,
  createPublicServerSupabaseClient: vi.fn(),
  createPrivilegedServiceRoleClient: vi.fn(),
  createUserScopedSupabaseClient: vi.fn(),
  extractBearerToken: (h: string | null | undefined) =>
    h?.startsWith('Bearer ') ? h.slice(7).trim() || null : null,
}));

vi.mock('@/src/infrastructure/supabase/studentAuthRepository', () => ({
  SupabaseStudentAuthRepository: vi.fn(),
  createStudentAuthService: () => world.studentAuthService,
}));

vi.mock('@/src/infrastructure/supabase/studentBookmarksRepository', () => ({
  SupabaseStudentBookmarksRepository: vi.fn(),
  createStudentBookmarksServiceForUser: () => world.bookmarksService,
}));

describe('Phase 2.6 Student Bookmarks API routes (TDD)', () => {
  beforeEach(() => {
    world = createBookmarksRouteWorld();
    process.env.STUDENT_SESSION_SECRET = 'test-student-session-secret-0123456789abcdef';
    process.env.APP_ORIGIN = 'http://localhost:3000';
  });

  function issueStudentCookie(userId: string, rawToken = 'valid-stu-bookmark-token-001') {
    world.sessions.set(rawToken, {
      id: `sess-${rawToken}`,
      userId,
      accountType: 'student',
      sessionKind: 'student_web',
      tokenHash: hashSessionToken(rawToken),
      deviceLabel: 'Web',
      issuedAt: '2026-12-11T17:00:00.000Z',
      expiresAt: '2026-12-11T19:00:00.000Z',
      lastSeenAt: '2026-12-11T17:20:00.000Z',
      revokedAt: null,
      revokedReason: null,
    });
    return `${STUDENT_SESSION_COOKIE}=${rawToken}`;
  }

  it('persists bookmarks per authenticated student, enforces CSRF & ownership, and returns safe DTOs', async () => {
    const { GET, POST } = await import('@/app/api/student/bookmarks/route');
    const { DELETE } = await import('@/app/api/student/bookmarks/[questionId]/route');

    // Unauthenticated & Guardian Bearer blocked (401)
    const unauthRes = await GET(new NextRequest('http://localhost:3000/api/student/bookmarks'));
    expect(unauthRes.status).toBe(401);

    const guardianRes = await POST(
      new NextRequest('http://localhost:3000/api/student/bookmarks', {
        method: 'POST',
        headers: {
          origin: 'http://localhost:3000',
          authorization: 'Bearer fake-guardian-jwt',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ questionId: QUESTION_1_ID }),
      })
    );
    expect(guardianRes.status).toBe(401);

    const cookie = issueStudentCookie(STUDENT_A_ID);

    // Cross-site POST blocked (403)
    const csrfRes = await POST(
      new NextRequest('http://localhost:3000/api/student/bookmarks', {
        method: 'POST',
        headers: {
          origin: 'https://evil.example',
          cookie,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ questionId: QUESTION_1_ID }),
      })
    );
    expect(csrfRes.status).toBe(403);

    // Spoofed studentId in body blocked (403)
    const spoofRes = await POST(
      new NextRequest('http://localhost:3000/api/student/bookmarks', {
        method: 'POST',
        headers: {
          origin: 'http://localhost:3000',
          cookie,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          questionId: QUESTION_1_ID,
          studentId: '77777777-7777-7777-7777-777777777779',
        }),
      })
    );
    expect(spoofRes.status).toBe(403);

    // Valid practice bookmark POST succeeds
    const addRes = await POST(
      new NextRequest('http://localhost:3000/api/student/bookmarks', {
        method: 'POST',
        headers: {
          origin: 'http://localhost:3000',
          cookie,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ questionId: QUESTION_1_ID, mode: 'practice' }),
      })
    );
    expect(addRes.status).toBe(201);
    const addedBody = await addRes.json();
    expect(addedBody.bookmarked).toBe(true);
    expect(() => assertSafeStudentPayload(addedBody)).not.toThrow();

    // GET filtered list succeeds with safe payload
    const listRes = await GET(
      new NextRequest('http://localhost:3000/api/student/bookmarks?examSlug=aissee&section=Mathematics', {
        headers: { cookie },
      })
    );
    expect(listRes.status).toBe(200);
    const listBody = await listRes.json();
    expect(listBody.bookmarks).toHaveLength(1);
    expect(listBody.bookmarks[0].sourcePath).toBe(`/practice/${PAPER_1_ID}?questionId=${QUESTION_1_ID}`);
    expect(() => assertSafeStudentPayload(listBody)).not.toThrow();

    // DELETE unbookmarks cleanly
    const delRes = await DELETE(
      new NextRequest(`http://localhost:3000/api/student/bookmarks/${QUESTION_1_ID}`, {
        method: 'DELETE',
        headers: {
          origin: 'http://localhost:3000',
          cookie,
        },
      }),
      { params: Promise.resolve({ questionId: QUESTION_1_ID }) }
    );
    expect(delRes.status).toBe(200);
    const delBody = await delRes.json();
    expect(delBody.bookmarked).toBe(false);

    const afterDelRes = await GET(
      new NextRequest('http://localhost:3000/api/student/bookmarks', { headers: { cookie } })
    );
    const afterDelBody = await afterDelRes.json();
    expect(afterDelBody.bookmarks).toHaveLength(0);
  });
});
