import 'server-only';
import { createPrivilegedServiceRoleClient } from '@/lib/supabaseServer';
import {
  InvalidStudentAuthInputError,
  StudentAuthForbiddenError,
  StudentAuthService,
  StudentCredentialConflictError,
  StudentSessionInvalidError,
  type StoredStudentAuthBundle,
  type StudentAuthRepository,
  type StudentSessionBundle,
} from '@/src/application/services/studentAuthService';
import type {
  AccountStatus,
  AccountType,
  AuthProvider,
  AuthSession,
  ConsentLegalAssuranceLevel,
  ConsentRecord,
  ConsentStatus,
  ConsentVerificationMethod,
  SessionKind,
  SessionRevocationReason,
  StudentCredentialState,
  UserRoleType,
} from '@/src/domain/identity';

const PROFILE_COLUMNS =
  'id, account_type, auth_provider, external_subject_id, display_name, target_class, birth_year, account_status, created_at, updated_at';

const STUDENT_CREDENTIAL_COLUMNS =
  'student_user_id, username, pin_hash, pin_updated_at, pin_reset_required, failed_pin_attempts, last_failed_at, locked_until';

const CONSENT_COLUMNS =
  'id, student_user_id, guardian_user_id, consent_version, verification_method, legal_assurance_level, consent_status, granted_at, withdrawn_at, withdrawal_reason, evidence_metadata_json';

function mapPostgrestError(err: { code?: string; message?: string }): Error {
  const code = err.code ?? '';
  const message = err.message ?? 'Student authentication persistence error.';
  if (code === 'P0401') return new StudentSessionInvalidError(message);
  if (code === 'P0403' || code === 'P0404') return new StudentAuthForbiddenError(message);
  if (code === '23505' || code === 'P0409') return new StudentCredentialConflictError(message);
  if (code === 'P0400' || code === '23514' || code === '22023') {
    return new InvalidStudentAuthInputError(message);
  }
  return new Error(message);
}

function mapConsentRow(row: Record<string, unknown>): ConsentRecord {
  return {
    id: String(row.id),
    studentUserId: String(row.student_user_id),
    guardianUserId: String(row.guardian_user_id),
    consentVersion: String(row.consent_version),
    verificationMethod: String(row.verification_method) as ConsentVerificationMethod,
    legalAssuranceLevel: String(row.legal_assurance_level) as ConsentLegalAssuranceLevel,
    consentStatus: String(row.consent_status) as ConsentStatus,
    grantedAt: String(row.granted_at),
    withdrawnAt: row.withdrawn_at ? String(row.withdrawn_at) : null,
    withdrawalReason: row.withdrawal_reason ? String(row.withdrawal_reason) : null,
    evidenceMetadata:
      row.evidence_metadata_json && typeof row.evidence_metadata_json === 'object'
        ? (row.evidence_metadata_json as Record<string, unknown>)
        : {},
  };
}

function mapSessionRpcRow(
  row: Record<string, unknown>,
  tokenHash: string
): StudentSessionBundle {
  const userId = String(row.user_id);
  const issuedAt = String(row.issued_at);
  const legalAssuranceLevel = String(row.legal_assurance_level) as ConsentLegalAssuranceLevel;
  const consentStatus = String(row.consent_status) as ConsentStatus;
  const verificationMethod: ConsentVerificationMethod =
    legalAssuranceLevel === 'statutory_dpdp_verified'
      ? 'statutory_dpdp_verified'
      : 'email_possession_attestation';

  return {
    session: {
      id: String(row.session_id),
      userId,
      accountType: String(row.account_type) as AccountType,
      sessionKind: String(row.session_kind) as SessionKind,
      tokenHash,
      issuedAt,
      expiresAt: String(row.expires_at),
      lastSeenAt: String(row.last_seen_at),
      revokedAt: null,
      revokedReason: null,
      deviceLabel: row.device_label ? String(row.device_label) : null,
    },
    account: {
      id: userId,
      accountType: String(row.account_type) as AccountType,
      authProvider: 'local_pin',
      externalSubjectId: null,
      displayName: String(row.display_name),
      targetClass:
        row.target_class === 6 || row.target_class === 9
          ? (row.target_class as 6 | 9)
          : null,
      birthYear: null,
      accountStatus: String(row.account_status) as AccountStatus,
      createdAt: issuedAt,
      updatedAt: issuedAt,
    },
    roles: ['student'],
    consents: [
      {
        id: 'rpc-validated-consent',
        studentUserId: userId,
        guardianUserId: 'guardian-verified',
        consentVersion: 'active',
        verificationMethod,
        legalAssuranceLevel,
        consentStatus,
        grantedAt: issuedAt,
        withdrawnAt: consentStatus === 'withdrawn' ? issuedAt : null,
        withdrawalReason: null,
        evidenceMetadata: {},
      },
    ],
  };
}

export class SupabaseStudentAuthRepository implements StudentAuthRepository {
  private getSystemServiceClient(reason: string, actorId: string | null = null) {
    return createPrivilegedServiceRoleClient({
      authorizedBy: 'system_worker',
      reason,
      actorId,
    });
  }

  private getGuardianOwnerClient(guardianUserId: string, reason: string) {
    return createPrivilegedServiceRoleClient({
      authorizedBy: 'authenticated_owner',
      reason,
      actorId: guardianUserId,
    });
  }

  async consumeRateLimitTx(input: {
    readonly bucketKey: string;
    readonly maxAttempts: number;
    readonly windowSeconds: number;
    readonly blockSeconds: number;
  }) {
    const supabase = this.getSystemServiceClient(
      'Consume HMAC-keyed student authentication rate-limit bucket'
    );
    const { data, error } = await supabase.rpc('consume_auth_rate_limit_tx', {
      p_bucket_key: input.bucketKey,
      p_max_attempts: input.maxAttempts,
      p_window_seconds: input.windowSeconds,
      p_block_seconds: input.blockSeconds,
    });
    if (error) {
      throw mapPostgrestError(error);
    }

    const row = (Array.isArray(data) ? data[0] : data) as Record<string, unknown> | undefined;
    if (!row) {
      throw new Error('consume_auth_rate_limit_tx returned no row.');
    }

    return {
      allowed: Boolean(row.allowed),
      remainingAttempts: Number(row.remaining_attempts ?? 0),
      retryAfterSeconds: Number(row.retry_after_seconds ?? 0),
    };
  }

  async setStudentCredentialsTx(input: {
    readonly guardianUserId: string;
    readonly studentUserId: string;
    readonly username: string;
    readonly pinHash: string;
    readonly pinResetRequired: boolean;
    readonly activateIfPending: boolean;
    readonly allowProvisional: boolean;
  }) {
    const supabase = this.getGuardianOwnerClient(
      input.guardianUserId,
      'Guardian provisioning or resetting linked student PIN credentials'
    );
    const { data, error } = await supabase.rpc('set_student_credentials_tx', {
      p_guardian_user_id: input.guardianUserId,
      p_student_user_id: input.studentUserId,
      p_username: input.username,
      p_pin_hash: input.pinHash,
      p_pin_reset_required: input.pinResetRequired,
      p_activate_if_eligible: input.activateIfPending,
      p_allow_provisional: input.allowProvisional,
    });
    if (error) {
      throw mapPostgrestError(error);
    }

    const row = (Array.isArray(data) ? data[0] : data) as Record<string, unknown> | undefined;
    if (!row) {
      throw new Error('set_student_credentials_tx returned no row.');
    }

    const credential: StudentCredentialState = {
      studentUserId: String(row.student_user_id),
      username: String(row.username),
      pinHashPresent: true,
      pinUpdatedAt: String(row.pin_updated_at),
      pinResetRequired: Boolean(row.pin_reset_required),
      failedPinAttempts: Number(row.failed_pin_attempts ?? 0),
      lastFailedAt: null,
      lockedUntil: row.locked_until ? String(row.locked_until) : null,
    };

    return {
      credential,
      revokedSessionCount: Number(row.revoked_session_count ?? 0),
      accountStatus: row.student_account_status
        ? (String(row.student_account_status) as AccountStatus)
        : undefined,
    };
  }

  async guardianUnlockStudentTx(input: {
    readonly guardianUserId: string;
    readonly studentUserId: string;
  }): Promise<StudentCredentialState> {
    const supabase = this.getGuardianOwnerClient(
      input.guardianUserId,
      'Guardian unlocking temporarily locked linked student account'
    );
    const { data, error } = await supabase.rpc('guardian_unlock_student_tx', {
      p_guardian_user_id: input.guardianUserId,
      p_student_user_id: input.studentUserId,
    });
    if (error) {
      throw mapPostgrestError(error);
    }

    const row = (Array.isArray(data) ? data[0] : data) as Record<string, unknown> | undefined;
    if (!row) {
      throw new Error('guardian_unlock_student_tx returned no row.');
    }

    return {
      studentUserId: String(row.student_user_id),
      username: String(row.username),
      pinHashPresent: true,
      pinUpdatedAt: String(row.pin_updated_at),
      pinResetRequired: Boolean(row.pin_reset_required),
      failedPinAttempts: Number(row.failed_pin_attempts ?? 0),
      lastFailedAt: null,
      lockedUntil: row.locked_until ? String(row.locked_until) : null,
    };
  }

  async findStudentAuthBundleByUsername(
    username: string
  ): Promise<StoredStudentAuthBundle | null> {
    const supabase = this.getSystemServiceClient(
      'Authenticate student login credentials by normalized username'
    );

    const { data: credRow, error: credErr } = await supabase
      .from('student_credentials')
      .select(STUDENT_CREDENTIAL_COLUMNS)
      .eq('username', username)
      .maybeSingle();

    if (credErr) {
      throw mapPostgrestError(credErr);
    }
    if (!credRow) {
      return null;
    }

    const studentUserId = String((credRow as { student_user_id: string }).student_user_id);

    const [
      { data: profileRow, error: profileErr },
      { data: roleRows, error: rolesErr },
      { data: consentRows, error: consentErr },
    ] = await Promise.all([
      supabase.from('profiles').select(PROFILE_COLUMNS).eq('id', studentUserId).maybeSingle(),
      supabase.from('user_roles').select('role').eq('user_id', studentUserId),
      supabase
        .from('consent_records')
        .select(CONSENT_COLUMNS)
        .eq('student_user_id', studentUserId)
        .order('granted_at', { ascending: false }),
    ]);

    if (profileErr) throw mapPostgrestError(profileErr);
    if (rolesErr) throw mapPostgrestError(rolesErr);
    if (consentErr) throw mapPostgrestError(consentErr);
    if (!profileRow) {
      return null;
    }

    const rawCred = credRow as Record<string, unknown>;
    const rawProfile = profileRow as Record<string, unknown>;

    return {
      account: {
        id: String(rawProfile.id),
        accountType: String(rawProfile.account_type) as AccountType,
        authProvider: String(rawProfile.auth_provider) as AuthProvider,
        externalSubjectId: rawProfile.external_subject_id
          ? String(rawProfile.external_subject_id)
          : null,
        displayName: String(rawProfile.display_name),
        targetClass:
          rawProfile.target_class === 6 || rawProfile.target_class === 9
            ? (rawProfile.target_class as 6 | 9)
            : null,
        birthYear: typeof rawProfile.birth_year === 'number' ? rawProfile.birth_year : null,
        accountStatus: String(rawProfile.account_status) as AccountStatus,
        createdAt: String(rawProfile.created_at),
        updatedAt: String(rawProfile.updated_at),
      },
      roles: (roleRows ?? []).map((r) => String((r as { role: string }).role) as UserRoleType),
      consents: (consentRows ?? []).map((r) => mapConsentRow(r as Record<string, unknown>)),
      credential: {
        studentUserId,
        username: String(rawCred.username),
        pinHashPresent:
          typeof rawCred.pin_hash === 'string' && rawCred.pin_hash.length > 0,
        pinUpdatedAt: String(rawCred.pin_updated_at),
        pinResetRequired: Boolean(rawCred.pin_reset_required),
        failedPinAttempts: Number(rawCred.failed_pin_attempts ?? 0),
        lastFailedAt: rawCred.last_failed_at ? String(rawCred.last_failed_at) : null,
        lockedUntil: rawCred.locked_until ? String(rawCred.locked_until) : null,
      },
      pinHash: String(rawCred.pin_hash ?? ''),
    };
  }

  async recordLoginFailureTx(input: {
    readonly studentUserId: string;
    readonly nextFailedAttempts: number;
    readonly lockedUntil: string | null;
    readonly maxFailedAttempts: number;
    readonly lockoutMinutes: number;
  }) {
    const supabase = this.getSystemServiceClient(
      'Record student PIN login failure and progressive lockout state',
      input.studentUserId
    );
    const { data, error } = await supabase.rpc('record_student_login_outcome_tx', {
      p_student_user_id: input.studentUserId,
      p_success: false,
      p_max_failed_attempts: input.maxFailedAttempts,
      p_lockout_minutes: input.lockoutMinutes,
    });
    if (error) {
      throw mapPostgrestError(error);
    }

    const row = (Array.isArray(data) ? data[0] : data) as Record<string, unknown> | undefined;
    if (!row) {
      throw new Error('record_student_login_outcome_tx returned no row.');
    }

    return {
      failedPinAttempts: Number(row.failed_pin_attempts ?? 0),
      lockedUntil: row.locked_until ? String(row.locked_until) : null,
      isLocked: Boolean(row.is_locked),
    };
  }

  async issueStudentSessionTx(input: {
    readonly studentUserId: string;
    readonly sessionKind: Extract<SessionKind, 'student_web' | 'student_mobile_future'>;
    readonly tokenHash: string;
    readonly ttlMinutes: number;
    readonly deviceLabel?: string | null;
    readonly allowProvisional: boolean;
  }): Promise<AuthSession> {
    const supabase = this.getSystemServiceClient(
      'Issue opaque server-managed student authentication session',
      input.studentUserId
    );
    const { data, error } = await supabase.rpc('issue_student_session_tx', {
      p_student_user_id: input.studentUserId,
      p_session_kind: input.sessionKind,
      p_token_hash: input.tokenHash,
      p_ttl_minutes: input.ttlMinutes,
      p_device_label: input.deviceLabel ?? null,
      p_allow_provisional: input.allowProvisional,
    });
    if (error) {
      throw mapPostgrestError(error);
    }

    const row = (Array.isArray(data) ? data[0] : data) as Record<string, unknown> | undefined;
    if (!row) {
      throw new Error('issue_student_session_tx returned no row.');
    }

    return {
      id: String(row.session_id),
      userId: String(row.user_id),
      accountType: String(row.account_type) as AccountType,
      sessionKind: String(row.session_kind) as SessionKind,
      tokenHash: input.tokenHash,
      issuedAt: String(row.issued_at),
      expiresAt: String(row.expires_at),
      lastSeenAt: String(row.last_seen_at),
      revokedAt: null,
      revokedReason: null,
      deviceLabel: row.device_label ? String(row.device_label) : null,
    };
  }

  async validateStudentSessionByHashTx(input: {
    readonly tokenHash: string;
    readonly allowProvisional: boolean;
  }): Promise<StudentSessionBundle | null> {
    const supabase = this.getSystemServiceClient(
      'Validate student opaque authentication session token digest'
    );
    const { data, error } = await supabase.rpc('validate_student_session_by_hash_tx', {
      p_token_hash: input.tokenHash,
      p_allow_provisional: input.allowProvisional,
    });
    if (error) {
      if (error.code === 'P0401') {
        return null;
      }
      throw mapPostgrestError(error);
    }

    const row = (Array.isArray(data) ? data[0] : data) as Record<string, unknown> | undefined;
    if (!row) {
      return null;
    }

    return mapSessionRpcRow(row, input.tokenHash);
  }

  async rotateStudentSessionTx(input: {
    readonly oldTokenHash: string;
    readonly newTokenHash: string;
    readonly ttlMinutes: number;
    readonly deviceLabel?: string | null;
    readonly allowProvisional: boolean;
  }): Promise<StudentSessionBundle> {
    const supabase = this.getSystemServiceClient(
      'Atomically rotate student opaque authentication session'
    );
    const { data, error } = await supabase.rpc('rotate_student_session_tx', {
      p_old_token_hash: input.oldTokenHash,
      p_new_token_hash: input.newTokenHash,
      p_ttl_minutes: input.ttlMinutes,
      p_device_label: input.deviceLabel ?? null,
      p_allow_provisional: input.allowProvisional,
    });
    if (error) {
      throw mapPostgrestError(error);
    }

    const row = (Array.isArray(data) ? data[0] : data) as Record<string, unknown> | undefined;
    if (!row) {
      throw new Error('rotate_student_session_tx returned no row.');
    }

    return mapSessionRpcRow(row, input.newTokenHash);
  }

  async revokeStudentSessionByHashTx(input: {
    readonly tokenHash: string;
    readonly reason?: SessionRevocationReason;
  }) {
    const supabase = this.getSystemServiceClient(
      'Revoke student opaque authentication session by digest'
    );
    const { data, error } = await supabase.rpc('revoke_student_session_by_hash_tx', {
      p_token_hash: input.tokenHash,
      p_reason: input.reason ?? 'LOGOUT',
    });
    if (error) {
      throw mapPostgrestError(error);
    }

    const row = (Array.isArray(data) ? data[0] : data) as Record<string, unknown> | undefined;
    if (!row) {
      return { sessionRevoked: false, alreadyExpiredOrRevoked: false };
    }

    return {
      sessionRevoked: Boolean(row.session_revoked),
      alreadyExpiredOrRevoked: Boolean(row.already_expired_or_revoked),
    };
  }
}

export function createStudentAuthService(): StudentAuthService {
  return new StudentAuthService(new SupabaseStudentAuthRepository());
}
