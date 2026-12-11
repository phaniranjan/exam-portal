import 'server-only';
import { createPrivilegedServiceRoleClient } from '@/lib/supabaseServer';
import {
  GuardianConflictError,
  GuardianForbiddenError,
  GuardianNotFoundError,
  GuardianOnboardingService,
  InvalidGuardianInputError,
  type CaptureProvisionalConsentTxInput,
  type EnsureGuardianProfileResultRecord,
  type EnsureGuardianProfileTxInput,
  type GuardianAccountRecord,
  type GuardianOnboardingRepository,
  type GuardianProvisionedStudentRecord,
  type ProvisionStudentTxInput,
  type WithdrawChildConsentTxInput,
} from '@/src/application/services/guardianOnboardingService';
import type {
  AccountStatus,
  AccountType,
  AuthProvider,
  ConsentLegalAssuranceLevel,
  ConsentRecord,
  ConsentStatus,
  ConsentVerificationMethod,
  GuardianLinkStatus,
  RelationshipLabel,
  UserRoleType,
} from '@/src/domain/identity';

const PROFILE_COLUMNS =
  'id, account_type, auth_provider, external_subject_id, display_name, target_class, birth_year, account_status, created_at, updated_at';

const LINK_COLUMNS =
  'id, guardian_user_id, student_user_id, relationship_label, status, linked_at';

const CONSENT_COLUMNS =
  'id, student_user_id, guardian_user_id, consent_version, verification_method, legal_assurance_level, consent_status, granted_at, withdrawn_at, withdrawal_reason, evidence_metadata_json';

function mapPostgrestError(err: { code?: string; message?: string }): Error {
  const code = err.code ?? '';
  const message = err.message ?? 'Guardian onboarding persistence error.';
  if (code === 'P0403') return new GuardianForbiddenError(message);
  if (code === 'P0404') return new GuardianNotFoundError(message);
  if (code === '23505' || code === 'P0409') return new GuardianConflictError(message);
  if (code === 'P0400' || code === '23514' || code === '22023') {
    return new InvalidGuardianInputError(message);
  }
  return new Error(message);
}

function mapProfileRow(row: Record<string, unknown>): GuardianAccountRecord {
  return {
    id: String(row.id),
    accountType: String(row.account_type) as AccountType,
    authProvider: String(row.auth_provider) as AuthProvider,
    externalSubjectId: row.external_subject_id ? String(row.external_subject_id) : null,
    displayName: String(row.display_name),
    targetClass:
      row.target_class === 6 || row.target_class === 9
        ? (row.target_class as 6 | 9)
        : null,
    birthYear: typeof row.birth_year === 'number' ? row.birth_year : null,
    accountStatus: String(row.account_status) as AccountStatus,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function mapConsentRow(row: Record<string, unknown>, idKey = 'id'): ConsentRecord {
  return {
    id: String(row[idKey]),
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

export class SupabaseGuardianOnboardingRepository implements GuardianOnboardingRepository {
  constructor(private readonly actorUserId: string) {}

  private getServiceClient(reason: string) {
    return createPrivilegedServiceRoleClient({
      authorizedBy: 'authenticated_owner',
      reason,
      actorId: this.actorUserId,
    });
  }

  async ensureGuardianProfileTx(
    input: EnsureGuardianProfileTxInput
  ): Promise<EnsureGuardianProfileResultRecord> {
    const supabase = this.getServiceClient(
      'Ensure verified guardian domain profile and role via RPC'
    );
    const { data, error } = await supabase.rpc('ensure_guardian_profile_tx', {
      p_preferred_profile_id: input.preferredProfileId,
      p_external_subject_id: input.externalSubjectId,
      p_display_name: input.displayName,
      p_update_display_name: input.updateDisplayName,
    });
    if (error) {
      throw mapPostgrestError(error);
    }

    const row = (Array.isArray(data) ? data[0] : data) as Record<string, unknown> | undefined;
    if (!row) {
      throw new Error('ensure_guardian_profile_tx returned no row.');
    }

    return {
      profile: {
        id: String(row.profile_id),
        accountType: String(row.account_type) as AccountType,
        authProvider: String(row.auth_provider) as AuthProvider,
        externalSubjectId: row.external_subject_id ? String(row.external_subject_id) : null,
        displayName: String(row.display_name),
        accountStatus: String(row.account_status) as AccountStatus,
        createdAt: String(row.created_at),
        updatedAt: String(row.updated_at),
      },
      roles: Array.isArray(row.roles) ? row.roles.map(String) as UserRoleType[] : [],
      created: Boolean(row.created),
    };
  }

  async getGuardianProfile(
    guardianUserId: string
  ): Promise<{ readonly profile: GuardianAccountRecord; readonly roles: readonly UserRoleType[] } | null> {
    const supabase = this.getServiceClient('Read verified guardian profile and roles');

    const { data: profileRow, error: profileErr } = await supabase
      .from('profiles')
      .select(PROFILE_COLUMNS)
      .eq('id', guardianUserId)
      .maybeSingle();

    if (profileErr) {
      throw mapPostgrestError(profileErr);
    }
    if (!profileRow) {
      return null;
    }

    const { data: roleRows, error: rolesErr } = await supabase
      .from('user_roles')
      .select('role')
      .eq('user_id', guardianUserId);

    if (rolesErr) {
      throw mapPostgrestError(rolesErr);
    }

    return {
      profile: mapProfileRow(profileRow as Record<string, unknown>),
      roles: (roleRows ?? []).map((r) => String((r as { role: string }).role) as UserRoleType),
    };
  }

  async listLinkedStudents(
    guardianUserId: string
  ): Promise<readonly GuardianProvisionedStudentRecord[]> {
    const supabase = this.getServiceClient('List linked students for verified guardian');

    const { data: linkRows, error: linksErr } = await supabase
      .from('guardian_student_links')
      .select(LINK_COLUMNS)
      .eq('guardian_user_id', guardianUserId)
      .eq('status', 'active')
      .order('linked_at', { ascending: true });

    if (linksErr) {
      throw mapPostgrestError(linksErr);
    }
    if (!linkRows || linkRows.length === 0) {
      return [];
    }

    const studentIds = linkRows.map((l) => String((l as { student_user_id: string }).student_user_id));

    const [{ data: studentRows, error: studentsErr }, { data: consentRows, error: consentsErr }] =
      await Promise.all([
        supabase.from('profiles').select(PROFILE_COLUMNS).in('id', studentIds),
        supabase
          .from('consent_records')
          .select(CONSENT_COLUMNS)
          .eq('guardian_user_id', guardianUserId)
          .in('student_user_id', studentIds)
          .order('granted_at', { ascending: false }),
      ]);

    if (studentsErr) throw mapPostgrestError(studentsErr);
    if (consentsErr) throw mapPostgrestError(consentsErr);

    const studentById = new Map<string, GuardianAccountRecord>();
    for (const raw of studentRows ?? []) {
      const mapped = mapProfileRow(raw as Record<string, unknown>);
      studentById.set(mapped.id, mapped);
    }

    const latestConsentByStudent = new Map<string, ConsentRecord>();
    for (const raw of consentRows ?? []) {
      const mapped = mapConsentRow(raw as Record<string, unknown>, 'id');
      if (!latestConsentByStudent.has(mapped.studentUserId)) {
        latestConsentByStudent.set(mapped.studentUserId, mapped);
      }
    }

    const results: GuardianProvisionedStudentRecord[] = [];
    for (const rawLink of linkRows) {
      const link = rawLink as {
        student_user_id: string;
        relationship_label: RelationshipLabel;
        status: GuardianLinkStatus;
      };
      const student = studentById.get(String(link.student_user_id));
      const consent = latestConsentByStudent.get(String(link.student_user_id));
      if (!student || !consent) {
        continue;
      }
      results.push({
        studentId: student.id,
        displayName: student.displayName,
        targetClass: student.targetClass ?? null,
        birthYear: student.birthYear ?? null,
        accountStatus: student.accountStatus,
        relationshipLabel: link.relationship_label,
        linkStatus: link.status,
        consent,
      });
    }

    return results;
  }

  async provisionStudentTx(
    input: ProvisionStudentTxInput
  ): Promise<GuardianProvisionedStudentRecord> {
    const supabase = this.getServiceClient('Provision child profile and provisional consent');
    const { data, error } = await supabase.rpc('provision_guardian_student_tx', {
      p_guardian_user_id: input.guardianUserId,
      p_display_name: input.displayName,
      p_target_class: input.targetClass,
      p_birth_year: input.birthYear,
      p_relationship_label: input.relationshipLabel,
      p_consent_version: input.consentVersion,
      p_verification_method: input.verificationMethod,
      p_legal_assurance_level: input.legalAssuranceLevel,
      p_evidence_metadata: input.evidenceMetadata,
    });
    if (error) {
      throw mapPostgrestError(error);
    }

    const row = (Array.isArray(data) ? data[0] : data) as Record<string, unknown> | undefined;
    if (!row) {
      throw new Error('provision_guardian_student_tx returned no row.');
    }

    return {
      studentId: String(row.student_id),
      displayName: String(row.display_name),
      targetClass:
        row.target_class === 6 || row.target_class === 9
          ? (row.target_class as 6 | 9)
          : null,
      birthYear: typeof row.birth_year === 'number' ? row.birth_year : null,
      accountStatus: String(row.account_status) as AccountStatus,
      relationshipLabel: String(row.relationship_label) as RelationshipLabel,
      linkStatus: String(row.link_status) as GuardianLinkStatus,
      consent: {
        id: String(row.consent_id),
        studentUserId: String(row.student_id),
        guardianUserId: input.guardianUserId,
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
      },
    };
  }

  async captureProvisionalConsentTx(
    input: CaptureProvisionalConsentTxInput
  ): Promise<ConsentRecord> {
    const supabase = this.getServiceClient('Capture provisional consent for linked student');
    const { data, error } = await supabase.rpc('capture_provisional_consent_tx', {
      p_guardian_user_id: input.guardianUserId,
      p_student_user_id: input.studentUserId,
      p_consent_version: input.consentVersion,
      p_verification_method: input.verificationMethod,
      p_legal_assurance_level: input.legalAssuranceLevel,
      p_evidence_metadata: input.evidenceMetadata,
    });
    if (error) {
      throw mapPostgrestError(error);
    }

    const row = (Array.isArray(data) ? data[0] : data) as Record<string, unknown> | undefined;
    if (!row) {
      throw new Error('capture_provisional_consent_tx returned no row.');
    }
    return mapConsentRow(row, 'consent_id');
  }

  async withdrawChildConsentTx(
    input: WithdrawChildConsentTxInput
  ): Promise<ConsentRecord> {
    const supabase = this.getServiceClient('Withdraw child consent and revoke student sessions');
    const { data, error } = await supabase.rpc('withdraw_child_consent_tx', {
      p_guardian_user_id: input.guardianUserId,
      p_student_user_id: input.studentUserId,
      p_reason: input.reason ?? null,
    });
    if (error) {
      throw mapPostgrestError(error);
    }

    const row = (Array.isArray(data) ? data[0] : data) as Record<string, unknown> | undefined;
    if (!row) {
      throw new Error('withdraw_child_consent_tx returned no row.');
    }
    return mapConsentRow(row, 'consent_id');
  }
}

export function createGuardianOnboardingServiceForActor(
  actorUserId: string,
  options?: { provisionalOnboardingEnabled?: boolean }
): GuardianOnboardingService {
  const repository = new SupabaseGuardianOnboardingRepository(actorUserId);
  return new GuardianOnboardingService(repository, options);
}
