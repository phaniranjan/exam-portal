import 'server-only';
import { NextResponse } from 'next/server';
import { AdminAuthConfigurationError } from '@/lib/adminAuthServer';
import { AuthenticationError, AuthorizationError } from '@/lib/authServer';
import {
  AdminAuthRequiredError,
  AdminConflictError,
  AdminForbiddenError,
  AdminNotFoundError,
  AdminPayloadTooLargeError,
  FourEyesViolationError,
  InvalidAdminInputError,
  InvalidLifecycleTransitionError,
} from '@/src/domain/admin';

export function toAdminErrorResponse(err: unknown): NextResponse {
  if (err instanceof AdminAuthConfigurationError) {
    return NextResponse.json({ error: err.message }, { status: 503 });
  }
  if (err instanceof AuthenticationError || err instanceof AdminAuthRequiredError) {
    return NextResponse.json({ error: err.message }, { status: 401 });
  }
  if (
    err instanceof AuthorizationError ||
    err instanceof AdminForbiddenError ||
    err instanceof FourEyesViolationError
  ) {
    return NextResponse.json({ error: err.message }, { status: 403 });
  }
  if (err instanceof AdminNotFoundError) {
    return NextResponse.json({ error: err.message }, { status: 404 });
  }
  if (err instanceof AdminConflictError) {
    return NextResponse.json({ error: err.message }, { status: 409 });
  }
  if (err instanceof AdminPayloadTooLargeError) {
    return NextResponse.json({ error: err.message }, { status: 413 });
  }
  if (err instanceof InvalidAdminInputError) {
    return NextResponse.json({ error: err.message }, { status: 400 });
  }
  if (err instanceof InvalidLifecycleTransitionError) {
    return NextResponse.json({ error: err.message }, { status: 422 });
  }

  console.error('[admin-api] Unexpected error:', err);
  return NextResponse.json(
    { error: 'An unexpected error occurred while processing the admin request.' },
    { status: 500 }
  );
}
