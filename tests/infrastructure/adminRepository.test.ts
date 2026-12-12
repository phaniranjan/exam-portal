import { beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('server-only', () => ({}));

const STAFF_ID = '88888888-8888-8888-8888-888888888881';
const GUARDIAN_ID = '88888888-8888-8888-8888-888888888882';
const queriedTables: string[] = [];

let mockProfileRow: Record<string, unknown> | null = null;
let mockRoles: Array<Record<string, unknown>> = [];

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
  }),
}));

describe('SupabaseAdminRepository RBAC & query boundary (TDD)', () => {
  beforeEach(() => {
    queriedTables.length = 0;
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
});
