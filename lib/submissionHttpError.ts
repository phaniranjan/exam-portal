import 'server-only';
import { NextResponse } from 'next/server';
import { AuthenticationError, AuthorizationError } from '@/lib/authServer';
import {
  AttemptAlreadyEvaluatedError,
  AttemptNotFoundError,
  IdempotencyConflictError,
  InvalidSubmissionInputError,
  PaperNotFoundError,
  SyncVersionConflictError,
} from '@/src/application/services/attemptSubmissionService';
import {
  AttemptExpiredError,
  AttemptOwnershipError,
  InvalidAttemptInputError,
  InvalidAttemptTransitionError,
  SessionConflictError,
} from '@/src/domain/attempts';
import { InvalidResponseError } from '@/src/domain/assessment';

export function toSubmissionErrorResponse(err: unknown): NextResponse {
  if (err instanceof AuthenticationError) {
    return NextResponse.json({ error: err.message }, { status: 401 });
  }
  if (err instanceof AuthorizationError || err instanceof AttemptOwnershipError) {
    return NextResponse.json({ error: err.message }, { status: 403 });
  }
  if (err instanceof PaperNotFoundError || err instanceof AttemptNotFoundError) {
    return NextResponse.json({ error: err.message }, { status: 404 });
  }
  if (
    err instanceof SessionConflictError ||
    err instanceof SyncVersionConflictError ||
    err instanceof IdempotencyConflictError ||
    err instanceof AttemptAlreadyEvaluatedError
  ) {
    return NextResponse.json({ error: err.message }, { status: 409 });
  }
  if (
    err instanceof InvalidSubmissionInputError ||
    err instanceof InvalidAttemptInputError ||
    err instanceof InvalidResponseError
  ) {
    return NextResponse.json({ error: err.message }, { status: 400 });
  }
  if (err instanceof InvalidAttemptTransitionError || err instanceof AttemptExpiredError) {
    return NextResponse.json({ error: err.message }, { status: 422 });
  }

  console.error('[submission-api] Unexpected error:', err);
  return NextResponse.json(
    { error: 'An unexpected error occurred while processing your exam request.' },
    { status: 500 }
  );
}
