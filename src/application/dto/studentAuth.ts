import type { AccountStatus, SessionKind, UserRoleType } from '@/src/domain/identity';

export interface StudentCredentialSummaryDto {
  readonly studentUserId: string;
  readonly username: string;
  readonly pinUpdatedAt: string;
  readonly pinResetRequired: boolean;
  readonly revokedSessionCount: number;
  readonly accountStatus?: AccountStatus;
}

export interface StudentUnlockSummaryDto {
  readonly studentUserId: string;
  readonly username: string;
  readonly pinResetRequired: boolean;
  readonly failedPinAttempts: number;
  readonly lockedUntil: string | null;
}

export interface StudentPrincipalDto {
  readonly id: string;
  readonly accountType: 'student';
  readonly displayName: string;
  readonly targetClass: 6 | 9 | null;
  readonly accountStatus: AccountStatus;
  readonly roles: readonly UserRoleType[];
}

export interface StudentSessionIssueDto {
  readonly rawSessionToken: string;
  readonly expiresAt: string;
  readonly student: StudentPrincipalDto;
}

export interface StudentSessionValidationDto {
  readonly sessionId: string;
  readonly sessionKind: SessionKind;
  readonly issuedAt: string;
  readonly expiresAt: string;
  readonly lastSeenAt: string;
  readonly deviceLabel: string | null;
  readonly student: StudentPrincipalDto;
}

export interface StudentLogoutResultDto {
  readonly signedOut: true;
  readonly sessionRevoked: boolean;
  readonly alreadyExpiredOrRevoked: boolean;
}
