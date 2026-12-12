import {
  AdminForbiddenError,
  extractStaffRoles,
  type AdminPrincipal,
} from '@/src/domain/admin';

export interface StoredStaffProfileRecord {
  readonly id: string;
  readonly accountType: 'staff' | 'guardian' | 'student';
  readonly accountStatus: string;
  readonly displayName: string;
  readonly roles: readonly string[];
}

export interface AdminAuthRepository {
  findStaffAccountByExternalSubject(
    externalSubjectId: string
  ): Promise<StoredStaffProfileRecord | null>;
}

export class AdminAuthService {
  constructor(private readonly repo: AdminAuthRepository) {}

  async resolveVerifiedStaffPrincipal(input: {
    readonly externalSubjectId: string;
    readonly email: string | null;
    readonly emailVerified: boolean;
  }): Promise<AdminPrincipal> {
    if (!input.emailVerified) {
      throw new AdminForbiddenError(
        'Verified email is required for staff portal authentication.'
      );
    }

    const normalizedSub = input.externalSubjectId?.trim() ?? '';
    if (!normalizedSub) {
      throw new AdminForbiddenError('Authenticated staff subject identifier is missing.');
    }

    const record = await this.repo.findStaffAccountByExternalSubject(normalizedSub);
    if (!record || record.accountType !== 'staff') {
      throw new AdminForbiddenError(
        'This account does not belong to an authorized staff member.'
      );
    }
    if (record.accountStatus !== 'active') {
      throw new AdminForbiddenError(
        `Staff account is not active (status: "${record.accountStatus}").`
      );
    }

    const staffRoles = extractStaffRoles(record.roles);
    if (staffRoles.length === 0) {
      throw new AdminForbiddenError(
        'Staff account has no assigned admin, content_manager, or reviewer role.'
      );
    }

    return {
      id: record.id,
      accountType: 'staff',
      accountStatus: record.accountStatus,
      displayName: record.displayName,
      email: input.email,
      roles: staffRoles,
    };
  }
}
