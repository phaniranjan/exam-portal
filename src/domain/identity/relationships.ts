import { InvalidIdentityInputError, InvalidRelationshipError } from './errors';
import { assertNonEmptyString, parseTimestamp } from './time';
import type {
  CreateGuardianStudentLinkInput,
  GuardianStudentLink,
  RelationshipLabel,
  TransitionGuardianStudentLinkInput,
} from './types';

const VALID_LABELS = new Set<RelationshipLabel>(['parent', 'legal_guardian']);

/**
 * Validates and creates a new active guardian-to-student link while enforcing
 * distinct guardian/student roles and blocking duplicate active links.
 */
export function createGuardianStudentLink(
  input: CreateGuardianStudentLinkInput
): GuardianStudentLink {
  const id = assertNonEmptyString(input.id, 'id');
  const guardianId = assertNonEmptyString(input.guardianAccount.id, 'guardianAccount.id');
  const studentId = assertNonEmptyString(input.studentAccount.id, 'studentAccount.id');

  if (guardianId === studentId) {
    throw new InvalidRelationshipError(
      'INVALID_RELATIONSHIP',
      'Guardian and student cannot be the same account.'
    );
  }
  if (input.guardianAccount.accountType !== 'guardian') {
    throw new InvalidRelationshipError(
      'INVALID_RELATIONSHIP',
      'guardianAccount must have accountType "guardian".'
    );
  }
  if (input.studentAccount.accountType !== 'student') {
    throw new InvalidRelationshipError(
      'INVALID_RELATIONSHIP',
      'studentAccount must have accountType "student".'
    );
  }
  if (!VALID_LABELS.has(input.relationshipLabel)) {
    throw new InvalidIdentityInputError('relationshipLabel must be "parent" or "legal_guardian".');
  }
  if (input.guardianAccount.accountStatus === 'erased' || input.studentAccount.accountStatus === 'erased') {
    throw new InvalidRelationshipError(
      'INVALID_RELATIONSHIP',
      'Cannot link erased accounts.'
    );
  }

  const linkedAt = parseTimestamp(input.linkedAt, 'linkedAt').iso;

  const hasDuplicateActive = (input.existingLinks ?? []).some(
    (link) =>
      link.guardianUserId === guardianId &&
      link.studentUserId === studentId &&
      link.status === 'active'
  );
  if (hasDuplicateActive) {
    throw new InvalidRelationshipError(
      'DUPLICATE_ACTIVE_RELATIONSHIP',
      'An active guardian-student link already exists for this pair.'
    );
  }

  return Object.freeze({
    id,
    guardianUserId: guardianId,
    studentUserId: studentId,
    relationshipLabel: input.relationshipLabel,
    status: 'active',
    linkedAt,
    revokedAt: null,
  });
}

/**
 * Transitions an active guardian-student link to unlinked or revoked immutably.
 */
export function transitionGuardianStudentLinkStatus(
  input: TransitionGuardianStudentLinkInput
): GuardianStudentLink {
  const { link, nextStatus } = input;
  if (link.status !== 'active') {
    throw new InvalidRelationshipError(
      'INVALID_RELATIONSHIP',
      `Cannot transition non-active guardian link from "${link.status}".`
    );
  }
  if (nextStatus !== 'unlinked' && nextStatus !== 'revoked') {
    throw new InvalidRelationshipError(
      'INVALID_RELATIONSHIP',
      `Invalid guardian link transition target "${nextStatus}".`
    );
  }

  const linkedEpoch = parseTimestamp(link.linkedAt, 'link.linkedAt').epochMs;
  const occurred = parseTimestamp(input.occurredAt, 'occurredAt');
  if (occurred.epochMs < linkedEpoch) {
    throw new InvalidIdentityInputError('occurredAt cannot be earlier than linkedAt.');
  }

  return Object.freeze({
    ...link,
    status: nextStatus,
    revokedAt: occurred.iso,
  });
}

/**
 * Returns student IDs actively managed by a guardian account (supporting 1 -> N children).
 */
export function getActiveLinkedStudentIds(
  guardianUserId: string,
  links: readonly GuardianStudentLink[]
): readonly string[] {
  const normalizedGuardianId = assertNonEmptyString(guardianUserId, 'guardianUserId');
  return Object.freeze(
    links
      .filter((link) => link.guardianUserId === normalizedGuardianId && link.status === 'active')
      .map((link) => link.studentUserId)
  );
}
