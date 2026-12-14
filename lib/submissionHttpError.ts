import 'server-only';
import { NextResponse } from 'next/server';
import {
  AuthenticationError,
  AuthorizationError,
  CsrfForbiddenError,
  InvalidJsonBodyError,
  PayloadTooLargeError,
} from '@/lib/authServer';
import { recordOperationalEvent } from '@/lib/operationalObservability';
import { sanitizeErrorForLog } from '@/lib/safeLogging';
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

function noStoreJson(body: Record<string, unknown>, status: number): NextResponse {
  return NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
}

export function toSubmissionErrorResponse(err: unknown): NextResponse {
  if (err instanceof StudentAuthConfigurationError) {
    return noStoreJson({ error: err.message }, 503);
  }
  if (err instanceof AuthenticationError || err instanceof StudentSessionInvalidError) {
    recordOperationalEvent({ category: 'session_revoked_or_invalid', detail: sanitizeErrorForLog(err) });
    return noStoreJson({ error: err.message }, 401);
  }
  if (err instanceof CsrfForbiddenError) {
    recordOperationalEvent({ category: 'csrf_blocked', detail: sanitizeErrorForLog(err) });
    return noStoreJson({ error: err.message }, 403);
  }
  if (
    err instanceof AuthorizationError ||
    err instanceof AttemptOwnershipError ||
    err instanceof BookmarkAccessError ||
    err instanceof StudentAuthForbiddenError ||
    err instanceof StudentPinResetRequiredError
  ) {
    recordOperationalEvent({ category: 'auth_failure', detail: sanitizeErrorForLog(err) });
    return noStoreJson({ error: err.message }, 403);
  }
  if (
    err instanceof PaperNotFoundError ||
    err instanceof AttemptNotFoundError ||
    err instanceof BookmarkTargetNotFoundError ||
    err instanceof PracticeSessionNotFoundError
  ) {
    return noStoreJson({ error: err.message }, 404);
  }
  if (err instanceof PayloadTooLargeError) {
    recordOperationalEvent({ category: 'payload_too_large', detail: sanitizeErrorForLog(err) });
    return noStoreJson({ error: err.message }, 413);
  }
  if (
    err instanceof SessionConflictError ||
    err instanceof SyncVersionConflictError ||
    err instanceof PracticeSessionConflictError
  ) {
    recordOperationalEvent({ category: 'sync_failure', detail: sanitizeErrorForLog(err) });
    return noStoreJson({ error: err.message }, 409);
  }
  if (
    err instanceof IdempotencyConflictError ||
    err instanceof AttemptAlreadyEvaluatedError ||
    err instanceof AttemptNotEvaluatedError
  ) {
    recordOperationalEvent({ category: 'submit_failure', detail: sanitizeErrorForLog(err) });
    return noStoreJson({ error: err.message }, 409);
  }
  if (
    err instanceof InvalidSubmissionInputError ||
    err instanceof InvalidAttemptInputError ||
    err instanceof InvalidResponseError ||
    err instanceof InvalidBookmarkInputError ||
    err instanceof InvalidPracticeSessionInputError ||
    err instanceof InvalidUnifiedAnalyticsFilterError ||
    err instanceof InvalidJsonBodyError
  ) {
    return noStoreJson({ error: err.message }, 400);
  }
  if (
    err instanceof InvalidAttemptTransitionError ||
    err instanceof AttemptExpiredError ||
    err instanceof PracticeSessionExpiredError ||
    err instanceof PracticeSessionExamClassMismatchError
  ) {
    recordOperationalEvent({ category: 'submit_failure', detail: sanitizeErrorForLog(err) });
    return noStoreJson({ error: err.message }, 422);
  }

  const safeMsg = sanitizeErrorForLog(err);
  recordOperationalEvent({ category: 'unexpected_server_error', detail: safeMsg });
  console.error('[submission-api] Unexpected error:', safeMsg);
  return noStoreJson(
    { error: 'An unexpected error occurred while processing your exam request.' },
    500
  );
}
