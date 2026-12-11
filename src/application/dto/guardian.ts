import type {
  AccountStatus,
  ConsentLegalAssuranceLevel,
  ConsentStatus,
  ConsentVerificationMethod,
  GuardianLinkStatus,
  RelationshipLabel,
  UserRoleType,
} from '@/src/domain/identity';

export interface GuardianProfileDto {
  readonly id: string;
  readonly accountType: 'guardian';
  readonly displayName: string;
  readonly accountStatus: AccountStatus;
  readonly roles: readonly UserRoleType[];
  readonly emailVerified: true;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface ConsentSummaryDto {
  readonly id: string;
  readonly studentUserId: string;
  readonly guardianUserId: string;
  readonly consentVersion: string;
  readonly verificationMethod: ConsentVerificationMethod;
  readonly legalAssuranceLevel: ConsentLegalAssuranceLevel;
  readonly consentStatus: ConsentStatus;
  readonly grantedAt: string;
  readonly withdrawnAt: string | null;
  readonly withdrawalReason: string | null;
}

export interface ProvisionedStudentDto {
  readonly id: string;
  readonly displayName: string;
  readonly targetClass: 6 | 9 | null;
  readonly birthYear: number | null;
  readonly accountStatus: AccountStatus;
  readonly relationshipLabel: RelationshipLabel;
  readonly linkStatus: GuardianLinkStatus;
  readonly consent: ConsentSummaryDto;
}
