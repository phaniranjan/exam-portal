import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
vi.mock('server-only', () => ({}));

import { AuthenticationError } from '@/lib/authServer';

const SUB_CM = 'supabase-sub-cm';
const SUB_REV = 'supabase-sub-rev';
const SUB_ADMIN = 'supabase-sub-admin';
const SUB_GUARDIAN = 'supabase-sub-guardian';
const SUB_SUSPENDED = 'supabase-sub-suspended';

const CM_PROFILE_ID = '88888888-8888-8888-8888-888888880901';
const REV_PROFILE_ID = '88888888-8888-8888-8888-888888880902';
const ADMIN_PROFILE_ID = '88888888-8888-8888-8888-888888880903';
const GUARDIAN_PROFILE_ID = '88888888-8888-8888-8888-888888880904';
const SUSPENDED_PROFILE_ID = '88888888-8888-8888-8888-888888880905';

const SESSION_STATE: {
  user: { userId: string; email: string | null; emailConfirmedAt: string | null } | null;
} = {
  user: null,
};

const rpcSpy = vi.fn();
const privilegedCtxSpy = vi.fn();

const PROFILE_ROWS: Record<
  string,
  { id: string; account_type: string; account_status: string; display_name: string; roles: string[] }
> = {
  [SUB_CM]: {
    id: CM_PROFILE_ID,
    account_type: 'staff',
    account_status: 'active',
    display_name: 'Content Manager A',
    roles: ['content_manager'],
  },
  [SUB_REV]: {
    id: REV_PROFILE_ID,
    account_type: 'staff',
    account_status: 'active',
    display_name: 'Reviewer B',
    roles: ['reviewer'],
  },
  [SUB_ADMIN]: {
    id: ADMIN_PROFILE_ID,
    account_type: 'staff',
    account_status: 'active',
    display_name: 'Lead Admin C',
    roles: ['admin'],
  },
  [SUB_GUARDIAN]: {
    id: GUARDIAN_PROFILE_ID,
    account_type: 'guardian',
    account_status: 'active',
    display_name: 'Parent User',
    roles: ['guardian'],
  },
  [SUB_SUSPENDED]: {
    id: SUSPENDED_PROFILE_ID,
    account_type: 'staff',
    account_status: 'suspended',
    display_name: 'Suspended Admin',
    roles: ['admin'],
  },
};

function createFakeServiceRoleClient() {
  return {
    from(table: string) {
      const filters: Record<string, string> = {};
      const builder = {
        select() {
          return builder;
        },
        eq(col: string, val: string) {
          filters[col] = val;
          return builder;
        },
        async maybeSingle() {
          if (table === 'profiles') {
            const match =
              PROFILE_ROWS[filters.external_subject_id ?? ''] ??
              Object.values(PROFILE_ROWS).find((r) => r.id === filters.id) ??
              null;
            return { data: match, error: null };
          }
          return { data: null, error: null };
        },
        then(
          resolve: (val: { data: Array<{ role: string }>; error: null }) => void,
          reject?: (err: unknown) => void
        ) {
          if (table === 'user_roles') {
            const profile = Object.values(PROFILE_ROWS).find((r) => r.id === filters.user_id);
            const roles = (profile?.roles ?? []).map((role) => ({ role }));
            return Promise.resolve({ data: roles, error: null }).then(resolve, reject);
          }
          return Promise.resolve({ data: [], error: null }).then(resolve, reject);
        },
      };
      return builder;
    },
    rpc: rpcSpy,
  };
}

vi.mock('@/lib/authServer', async () => {
  const actual = await vi.importActual<typeof import('@/lib/authServer')>('@/lib/authServer');
  return {
    ...actual,
    authenticateRequest: vi.fn(async () => {
      if (!SESSION_STATE.user) {
        throw new AuthenticationError('Authentication required.');
      }
      return SESSION_STATE.user;
    }),
  };
});

vi.mock('@/lib/supabaseServer', async () => {
  const actual = await vi.importActual<typeof import('@/lib/supabaseServer')>('@/lib/supabaseServer');
  return {
    ...actual,
    isSupabaseServerConfigured: () => true,
    isServiceRoleConfigured: () => true,
    createPrivilegedServiceRoleClient: vi.fn((ctx: unknown) => {
      privilegedCtxSpy(ctx);
      return createFakeServiceRoleClient();
    }),
  };
});

describe('Phase 4.2 API Actor Derivation & Impersonation Prevention (End-to-End Auth -> Service -> Repo)', () => {
  const origAppOrigin = process.env.APP_ORIGIN;

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.APP_ORIGIN = 'http://localhost:3000';
    SESSION_STATE.user = null;
  });

  afterEach(() => {
    if (origAppOrigin === undefined) delete process.env.APP_ORIGIN;
    else process.env.APP_ORIGIN = origAppOrigin;
  });

  it('derives p_actor_user_id and p_actor_role exclusively from verified session + DB role and ignores spoofed headers', async () => {
    const { PATCH } = await import(
      '@/app/api/admin/ingestion/documents/[documentId]/expected-questions/route'
    );
    const { POST } = await import(
      '@/app/api/admin/ingestion/drafts/[draftId]/verify-classification/route'
    );

    SESSION_STATE.user = {
      userId: SUB_CM,
      email: 'cm@example.org',
      emailConfirmedAt: '2026-12-01T00:00:00Z',
    };
    rpcSpy.mockResolvedValueOnce({
      data: [
        {
          id: 'doc-123',
          expected_question_count: 125,
          expected_question_count_pdf_compared: true,
          expected_question_count_attested_by: CM_PROFILE_ID,
          expected_question_count_attested_at: '2026-12-14T10:15:00.000Z',
          expected_question_count_verified_at: '2026-12-14T10:15:00.000Z',
        },
      ],
      error: null,
    });

    const patchRes = await PATCH(
      new NextRequest(
        'http://localhost:3000/api/admin/ingestion/documents/doc-123/expected-questions',
        {
          method: 'PATCH',
          headers: {
            origin: 'http://localhost:3000',
            'content-type': 'application/json',
            'x-actor-user-id': ADMIN_PROFILE_ID,
            'x-admin-user-id': ADMIN_PROFILE_ID,
            'x-actor-role': 'admin',
            'x-user-id': ADMIN_PROFILE_ID,
          },
          body: JSON.stringify({ expectedQuestionCount: 125, sourcePdfCompared: true }),
        }
      ),
      { params: Promise.resolve({ documentId: 'doc-123' }) }
    );
    expect(patchRes.status).toBe(200);
    expect(rpcSpy).toHaveBeenCalledTimes(1);
    expect(rpcSpy).toHaveBeenCalledWith('admin_set_source_document_expected_questions_tx', {
      p_actor_user_id: CM_PROFILE_ID,
      p_actor_role: 'content_manager',
      p_source_document_id: 'doc-123',
      p_expected_question_count: 125,
      p_source_pdf_compared: true,
    });
    expect(privilegedCtxSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({
        authorizedBy: 'rbac_admin',
        actorId: CM_PROFILE_ID,
      })
    );

    vi.clearAllMocks();
    SESSION_STATE.user = {
      userId: SUB_REV,
      email: 'rev@example.org',
      emailConfirmedAt: '2026-12-01T00:00:00Z',
    };
    rpcSpy.mockResolvedValueOnce({
      data: [
        {
          id: 'draft-456',
          classification_verified_at: '2026-12-14T10:16:00.000Z',
        },
      ],
      error: null,
    });

    const postRes = await POST(
      new NextRequest(
        'http://localhost:3000/api/admin/ingestion/drafts/draft-456/verify-classification',
        {
          method: 'POST',
          headers: {
            origin: 'http://localhost:3000',
            'content-type': 'application/json',
            'x-actor-user-id': ADMIN_PROFILE_ID,
            'x-actor-role': 'admin',
          },
          body: JSON.stringify({
            subjectId: 'subj-1',
            sectionId: 'sec-1',
            topicLabel: 'Number System',
            notes: 'Checked syllabus mapping',
          }),
        }
      ),
      { params: Promise.resolve({ draftId: 'draft-456' }) }
    );
    expect(postRes.status).toBe(200);
    expect(rpcSpy).toHaveBeenCalledWith('admin_verify_extracted_classification_tx', {
      p_actor_user_id: REV_PROFILE_ID,
      p_actor_role: 'reviewer',
      p_draft_id: 'draft-456',
      p_subject_id: 'subj-1',
      p_section_id: 'sec-1',
      p_topic_label: 'Number System',
      p_notes: 'Checked syllabus mapping',
    });
  });

  it('rejects client-supplied actor impersonation and provenance fields before any RPC executes', async () => {
    const { PATCH } = await import(
      '@/app/api/admin/ingestion/documents/[documentId]/expected-questions/route'
    );
    const { POST } = await import(
      '@/app/api/admin/ingestion/drafts/[draftId]/verify-classification/route'
    );

    SESSION_STATE.user = {
      userId: SUB_CM,
      email: 'cm@example.org',
      emailConfirmedAt: '2026-12-01T00:00:00Z',
    };

    for (const spoofedBody of [
      { expectedQuestionCount: 125, sourcePdfCompared: true, actorUserId: ADMIN_PROFILE_ID },
      { expectedQuestionCount: 125, sourcePdfCompared: true, actor_role: 'admin' },
      { expectedQuestionCount: 125, sourcePdfCompared: true, verifiedBy: ADMIN_PROFILE_ID },
      { expectedQuestionCount: 125, sourcePdfCompared: true, expectedQuestionCountVerifiedBy: ADMIN_PROFILE_ID },
      { expectedQuestionCount: 125, sourcePdfCompared: true, attestedBy: ADMIN_PROFILE_ID },
      { expectedQuestionCount: 125, sourcePdfCompared: true, expectedQuestionCountAttestedBy: ADMIN_PROFILE_ID },
      { expectedQuestionCount: 125, sourcePdfCompared: false },
    ]) {
      const res = await PATCH(
        new NextRequest(
          'http://localhost:3000/api/admin/ingestion/documents/doc-123/expected-questions',
          {
            method: 'PATCH',
            headers: { origin: 'http://localhost:3000', 'content-type': 'application/json' },
            body: JSON.stringify(spoofedBody),
          }
        ),
        { params: Promise.resolve({ documentId: 'doc-123' }) }
      );
      expect(res.status).toBe(400);
      expect(rpcSpy).not.toHaveBeenCalled();
    }

    SESSION_STATE.user = {
      userId: SUB_REV,
      email: 'rev@example.org',
      emailConfirmedAt: '2026-12-01T00:00:00Z',
    };

    for (const spoofedBody of [
      {
        subjectId: 'subj-1',
        sectionId: 'sec-1',
        topicLabel: 'Decimals',
        actorUserId: ADMIN_PROFILE_ID,
      },
      {
        subjectId: 'subj-1',
        sectionId: 'sec-1',
        topicLabel: 'Decimals',
        actorRole: 'admin',
      },
      {
        subjectId: 'subj-1',
        sectionId: 'sec-1',
        topicLabel: 'Decimals',
        classificationVerifiedBy: ADMIN_PROFILE_ID,
      },
      {
        subjectId: 'subj-1',
        sectionId: 'sec-1',
        topicLabel: 'Decimals',
        preparedBy: CM_PROFILE_ID,
      },
    ]) {
      const res = await POST(
        new NextRequest(
          'http://localhost:3000/api/admin/ingestion/drafts/draft-456/verify-classification',
          {
            method: 'POST',
            headers: { origin: 'http://localhost:3000', 'content-type': 'application/json' },
            body: JSON.stringify(spoofedBody),
          }
        ),
        { params: Promise.resolve({ draftId: 'draft-456' }) }
      );
      expect(res.status).toBe(400);
      expect(rpcSpy).not.toHaveBeenCalled();
    }
  });

  it('blocks unauthenticated callers, non-staff, suspended staff, and cross-role staff from calling coverage RPCs', async () => {
    const { PATCH } = await import(
      '@/app/api/admin/ingestion/documents/[documentId]/expected-questions/route'
    );
    const { POST } = await import(
      '@/app/api/admin/ingestion/drafts/[draftId]/verify-classification/route'
    );

    // 1. Unauthenticated caller
    SESSION_STATE.user = null;
    const unauthPatch = await PATCH(
      new NextRequest(
        'http://localhost:3000/api/admin/ingestion/documents/doc-123/expected-questions',
        {
          method: 'PATCH',
          headers: { origin: 'http://localhost:3000', 'content-type': 'application/json' },
          body: JSON.stringify({ expectedQuestionCount: 50 }),
        }
      ),
      { params: Promise.resolve({ documentId: 'doc-123' }) }
    );
    expect(unauthPatch.status).toBe(401);
    expect(rpcSpy).not.toHaveBeenCalled();

    // 2. Guardian (non-staff) caller
    SESSION_STATE.user = {
      userId: SUB_GUARDIAN,
      email: 'parent@example.org',
      emailConfirmedAt: '2026-12-01T00:00:00Z',
    };
    const guardianPost = await POST(
      new NextRequest(
        'http://localhost:3000/api/admin/ingestion/drafts/draft-456/verify-classification',
        {
          method: 'POST',
          headers: { origin: 'http://localhost:3000', 'content-type': 'application/json' },
          body: JSON.stringify({ subjectId: 's', sectionId: 'sec', topicLabel: 'Topic' }),
        }
      ),
      { params: Promise.resolve({ draftId: 'draft-456' }) }
    );
    expect(guardianPost.status).toBe(403);
    expect(rpcSpy).not.toHaveBeenCalled();

    // 3. Suspended staff caller
    SESSION_STATE.user = {
      userId: SUB_SUSPENDED,
      email: 'suspended@example.org',
      emailConfirmedAt: '2026-12-01T00:00:00Z',
    };
    const suspendedPatch = await PATCH(
      new NextRequest(
        'http://localhost:3000/api/admin/ingestion/documents/doc-123/expected-questions',
        {
          method: 'PATCH',
          headers: { origin: 'http://localhost:3000', 'content-type': 'application/json' },
          body: JSON.stringify({ expectedQuestionCount: 50 }),
        }
      ),
      { params: Promise.resolve({ documentId: 'doc-123' }) }
    );
    expect(suspendedPatch.status).toBe(403);
    expect(rpcSpy).not.toHaveBeenCalled();

    // 4. Reviewer lacks manage_ingestion -> cannot modify expectedQuestionCount
    SESSION_STATE.user = {
      userId: SUB_REV,
      email: 'rev@example.org',
      emailConfirmedAt: '2026-12-01T00:00:00Z',
    };
    const reviewerPatch = await PATCH(
      new NextRequest(
        'http://localhost:3000/api/admin/ingestion/documents/doc-123/expected-questions',
        {
          method: 'PATCH',
          headers: { origin: 'http://localhost:3000', 'content-type': 'application/json' },
          body: JSON.stringify({ expectedQuestionCount: 50 }),
        }
      ),
      { params: Promise.resolve({ documentId: 'doc-123' }) }
    );
    expect(reviewerPatch.status).toBe(403);
    expect(rpcSpy).not.toHaveBeenCalled();

    // 5. Content manager lacks review_extracted_questions -> cannot verify classification
    SESSION_STATE.user = {
      userId: SUB_CM,
      email: 'cm@example.org',
      emailConfirmedAt: '2026-12-01T00:00:00Z',
    };
    const cmPost = await POST(
      new NextRequest(
        'http://localhost:3000/api/admin/ingestion/drafts/draft-456/verify-classification',
        {
          method: 'POST',
          headers: { origin: 'http://localhost:3000', 'content-type': 'application/json' },
          body: JSON.stringify({ subjectId: 's', sectionId: 'sec', topicLabel: 'Topic' }),
        }
      ),
      { params: Promise.resolve({ draftId: 'draft-456' }) }
    );
    expect(cmPost.status).toBe(403);
    expect(rpcSpy).not.toHaveBeenCalled();
  });
});
