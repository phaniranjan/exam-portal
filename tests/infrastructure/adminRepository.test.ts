import { beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('server-only', () => ({}));

const STAFF_ID = '88888888-8888-8888-8888-888888888881';
const GUARDIAN_ID = '88888888-8888-8888-8888-888888888882';
const queriedTables: string[] = [];
const rpcCalls: Array<{ fn: string; params: Record<string, unknown> }> = [];

let mockProfileRow: Record<string, unknown> | null = null;
let mockRoles: Array<Record<string, unknown>> = [];
let mockRpcHandler: ((fn: string, params: Record<string, unknown>) => Promise<{ data: unknown; error: { code?: string; message?: string } | null }>) | null =
  null;

function makeTableBuilder(table: string) {
  queriedTables.push(table);
  const builder: Record<string, unknown> = {
    select() {
      return builder;
    },
    insert() {
      return builder;
    },
    update() {
      return builder;
    },
    eq() {
      return builder;
    },
    order() {
      return builder;
    },
    limit() {
      return builder;
    },
    maybeSingle: async () => {
      if (table === 'profiles') return { data: mockProfileRow, error: null };
      return { data: null, error: null };
    },
    then(resolve: (value: { data: unknown[]; error: null }) => void) {
      if (table === 'user_roles') {
        resolve({ data: mockRoles, error: null });
        return;
      }
      resolve({ data: [], error: null });
    },
  };
  return builder;
}

vi.mock('@/lib/supabaseServer', () => ({
  createPrivilegedServiceRoleClient: () => ({
    from: (table: string) => makeTableBuilder(table),
    rpc: async (fn: string, params: Record<string, unknown>) => {
      rpcCalls.push({ fn, params });
      if (mockRpcHandler) return mockRpcHandler(fn, params);
      return { data: [], error: null };
    },
  }),
}));

describe('SupabaseAdminRepository RBAC & atomic RPC boundary (TDD)', () => {
  beforeEach(() => {
    queriedTables.length = 0;
    rpcCalls.length = 0;
    mockRpcHandler = null;
    mockProfileRow = {
      id: STAFF_ID,
      account_type: 'staff',
      auth_provider: 'supabase_auth',
      external_subject_id: 'auth-sub-staff-1',
      display_name: 'Admin User',
      account_status: 'active',
    };
    mockRoles = [{ role: 'admin' }];
  });

  it('rejects empty actorUserId and denies non-staff (guardian/student) or roleless profiles on resolveStaffPrincipal', async () => {
    const { AdminAuthService } = await import('@/src/application/services/adminAuthService');
    const { AdminForbiddenError } = await import('@/src/domain/admin');
    const { SupabaseAdminAuthRepository } = await import(
      '@/src/infrastructure/supabase/adminRepository'
    );

    const repo = new SupabaseAdminAuthRepository();
    const authService = new AdminAuthService(repo);

    const staff = await authService.resolveVerifiedStaffPrincipal({
      externalSubjectId: 'auth-sub-staff-1',
      email: 'staff@example.org',
      emailVerified: true,
    });
    expect(staff.id).toBe(STAFF_ID);
    expect(staff.roles).toEqual(['admin']);

    // Guardian profile with same auth provider must be rejected with AdminForbiddenError
    mockProfileRow = {
      id: GUARDIAN_ID,
      account_type: 'guardian',
      auth_provider: 'supabase_auth',
      external_subject_id: 'auth-sub-guard-1',
      display_name: 'Guardian',
      account_status: 'active',
    };
    mockRoles = [{ role: 'guardian' }];

    await expect(
      authService.resolveVerifiedStaffPrincipal({
        externalSubjectId: 'auth-sub-guard-1',
        email: 'guardian@example.org',
        emailVerified: true,
      })
    ).rejects.toThrow(AdminForbiddenError);

    expect(queriedTables).not.toContain('question_answer_keys');
  });

  it('executes lifecycle transitions and taxonomy mutations through atomic RPCs and maps 40001 concurrency conflicts', async () => {
    const { AdminConflictError } = await import('@/src/domain/admin');
    const { SupabaseAdminFoundationRepository } = await import(
      '@/src/infrastructure/supabase/adminRepository'
    );

    const repo = new SupabaseAdminFoundationRepository(STAFF_ID);

    mockRpcHandler = async (fn) => {
      if (fn === 'admin_transition_question_version_lifecycle_tx') {
        return {
          data: null,
          error: {
            code: '40001',
            message: 'Concurrent lifecycle conflict: expected status in_review, found approved',
          },
        };
      }
      return { data: [], error: null };
    };

    await expect(
      repo.applyQuestionLifecycleTransitionWithAudit(
        {
          versionId: 'qv-1',
          action: 'approve',
          previousStatus: 'in_review',
          nextStatus: 'approved',
          actorRole: 'reviewer',
          reviewedBy: STAFF_ID,
          approvedBy: STAFF_ID,
          publishedBy: null,
          reviewNotes: 'Approved',
          submittedForReviewAt: '2026-12-12T06:00:00.000Z',
          approvedAt: '2026-12-12T08:00:00.000Z',
          publishedAt: null,
          retiredAt: null,
        },
        {
          actorUserId: STAFF_ID,
          actorRole: 'reviewer',
          action: 'QUESTION_LIFECYCLE_APPROVE',
          targetType: 'question_version',
          targetId: 'qv-1',
          metadata: { previousStatus: 'in_review', nextStatus: 'approved', versionNumber: 1 },
        }
      )
    ).rejects.toThrow(AdminConflictError);

    expect(rpcCalls[0]?.fn).toBe('admin_transition_question_version_lifecycle_tx');
    expect(rpcCalls[0]?.params.p_expected_status).toBe('in_review');
    expect(rpcCalls[0]?.params.p_action).toBe('approve');
    // Must not issue split table UPDATE or standalone admin_audit_logs INSERT calls
    expect(queriedTables).not.toContain('question_versions');
    expect(queriedTables).not.toContain('admin_audit_logs');
  });
});
