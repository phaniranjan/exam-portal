import 'server-only';
import { NextResponse } from 'next/server';
import { AuthenticationError, AuthorizationError } from '@/lib/authServer';
import { StudentAuthConfigurationError } from '@/lib/studentAuthServer';
import {
  AttemptAlreadyEvaluatedError,
  AttemptNotFoundError,
  IdempotencyConflictError,
  InvalidSubmissionInputError,
  PaperNotFoundError,
  SyncVersionConflictError,
} from '@/src/application/services/attemptSubmissionService';
import { AttemptNotEvaluatedError } from '@/src/application/services/studentResultsService';
import {
  BookmarkAccessError,
  BookmarkTargetNotFoundError,
  InvalidBookmarkInputError,
} from '@/src/domain/bookmarks';
import {
  StudentAuthForbiddenError,
  StudentPinResetRequiredError,
  StudentSessionInvalidError,
} from '@/src/application/services/studentAuthService';
import {
  AttemptExpiredError,
  AttemptOwnershipError,
  InvalidAttemptInputError,
  InvalidAttemptTransitionError,
  SessionConflictError,
} from '@/src/domain/attempts';
import {
  InvalidPracticeSessionInputError,
  PracticeSessionConflictError,
  PracticeSessionExamClassMismatchError,
  PracticeSessionExpiredError,
  PracticeSessionNotFoundError,
} from '@/src/application/services/studentPracticeSessionService';
import { InvalidUnifiedAnalyticsFilterError } from '@/src/application/services/unifiedStudentAnalyticsService';
import { InvalidResponseError } from '@/src/domain/assessment';

export function toSubmissionErrorResponse(err: unknown): NextResponse {
  if (err instanceof StudentAuthConfigurationError) {
    return NextResponse.json({ error: err.message }, { status: 503 });
  }
  if (err instanceof AuthenticationError || err instanceof StudentSessionInvalidError) {
    return NextResponse.json({ error: err.message }, { status: 401 });
  }
  if (
    err instanceof AuthorizationError ||
    err instanceof AttemptOwnershipError ||
    err instanceof BookmarkAccessError ||
    err instanceof StudentAuthForbiddenError ||
    err instanceof StudentPinResetRequiredError
  ) {
    return NextResponse.json({ error: err.message }, { status: 403 });
  }
  if (
    err instanceof PaperNotFoundError ||
    err instanceof AttemptNotFoundError ||
    err instanceof BookmarkTargetNotFoundError ||
    err instanceof PracticeSessionNotFoundError
  ) {
    return NextResponse.json({ error: err.message }, { status: 404 });
  }
  if (
    err instanceof SessionConflictError ||
    err instanceof SyncVersionConflictError ||
    err instanceof IdempotencyConflictError ||
    err instanceof AttemptAlreadyEvaluatedError ||
    err instanceof AttemptNotEvaluatedError ||
    err instanceof PracticeSessionConflictError
  ) {
    return NextResponse.json({ error: err.message }, { status: 409 });
  }
  if (
    err instanceof InvalidSubmissionInputError ||
    err instanceof InvalidAttemptInputError ||
    err instanceof InvalidResponseError ||
    err instanceof InvalidBookmarkInputError ||
    err instanceof InvalidPracticeSessionInputError ||
    err instanceof InvalidUnifiedAnalyticsFilterError
  ) {
    return NextResponse.json({ error: err.message }, { status: 400 });
  }
  if (
    err instanceof InvalidAttemptTransitionError ||
    err instanceof AttemptExpiredError ||
    err instanceof PracticeSessionExpiredError ||
    err instanceof PracticeSessionExamClassMismatchError
  ) {
    return NextResponse.json({ error: err.message }, { status: 422 });
  }

  console.error('[submission-api] Unexpected error:', err);
  return NextResponse.json(
    { error: 'An unexpected error occurred while processing your exam request.' },
    { status: 500 }
  );
}
