import 'server-only';
import { NextResponse } from 'next/server';
import { AdminAuthConfigurationError } from '@/lib/adminAuthServer';
import {
  AuthenticationError,
  AuthorizationError,
  CsrfForbiddenError,
  InvalidJsonBodyError,
  PayloadTooLargeError,
} from '@/lib/authServer';
import { recordOperationalEvent } from '@/lib/operationalObservability';
import { sanitizeErrorForLog } from '@/lib/safeLogging';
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

function noStoreJson(body: Record<string, unknown>, status: number): NextResponse {
  return NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
}

export function toAdminErrorResponse(err: unknown): NextResponse {
  if (err instanceof AdminAuthConfigurationError) {
    return noStoreJson({ error: err.message }, 503);
  }
  if (err instanceof AuthenticationError || err instanceof AdminAuthRequiredError) {
    recordOperationalEvent({ category: 'auth_failure', detail: sanitizeErrorForLog(err) });
    return noStoreJson({ error: err.message }, 401);
  }
  if (err instanceof CsrfForbiddenError) {
    recordOperationalEvent({ category: 'csrf_blocked', detail: sanitizeErrorForLog(err) });
    return noStoreJson({ error: err.message }, 403);
  }
  if (
    err instanceof AuthorizationError ||
    err instanceof AdminForbiddenError ||
    err instanceof FourEyesViolationError
  ) {
    recordOperationalEvent({ category: 'auth_failure', detail: sanitizeErrorForLog(err) });
    return noStoreJson({ error: err.message }, 403);
  }
  if (err instanceof AdminNotFoundError) {
    return noStoreJson({ error: err.message }, 404);
  }
  if (err instanceof AdminConflictError) {
    return noStoreJson({ error: err.message }, 409);
  }
  if (err instanceof AdminPayloadTooLargeError || err instanceof PayloadTooLargeError) {
    recordOperationalEvent({ category: 'payload_too_large', detail: sanitizeErrorForLog(err) });
    return noStoreJson({ error: err.message }, 413);
  }
  if (err instanceof InvalidAdminInputError || err instanceof InvalidJsonBodyError) {
    return noStoreJson({ error: err.message }, 400);
  }
  if (err instanceof InvalidLifecycleTransitionError) {
    return noStoreJson({ error: err.message }, 422);
  }

  const safeMsg = sanitizeErrorForLog(err);
  recordOperationalEvent({ category: 'unexpected_server_error', detail: safeMsg });
  console.error('[admin-api] Unexpected error:', safeMsg);
  return noStoreJson(
    { error: 'An unexpected error occurred while processing the admin request.' },
    500
  );
}
