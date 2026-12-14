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
import {
  GuardianConflictError,
  GuardianForbiddenError,
  GuardianNotFoundError,
  InvalidGuardianInputError,
  OnboardingDisabledError,
} from '@/src/application/services/guardianOnboardingService';
import { StudentAuthConfigurationError } from '@/lib/studentAuthServer';
import {
  InvalidStudentAuthInputError,
  StudentAuthForbiddenError,
  StudentCredentialConflictError,
} from '@/src/application/services/studentAuthService';
import {
  ConsentDomainError,
  CredentialPolicyError,
  InvalidIdentityInputError,
} from '@/src/domain/identity';

function noStoreJson(body: Record<string, unknown>, status: number): NextResponse {
  return NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
}

export function toGuardianErrorResponse(err: unknown): NextResponse {
  if (err instanceof StudentAuthConfigurationError) {
    return noStoreJson({ error: err.message }, 503);
  }
  if (err instanceof AuthenticationError) {
    recordOperationalEvent({ category: 'auth_failure', detail: sanitizeErrorForLog(err) });
    return noStoreJson({ error: err.message }, 401);
  }
  if (err instanceof CsrfForbiddenError) {
    recordOperationalEvent({ category: 'csrf_blocked', detail: sanitizeErrorForLog(err) });
    return noStoreJson({ error: err.message }, 403);
  }
  if (
    err instanceof AuthorizationError ||
    err instanceof GuardianForbiddenError ||
    err instanceof OnboardingDisabledError ||
    err instanceof ConsentDomainError ||
    err instanceof StudentAuthForbiddenError
  ) {
    recordOperationalEvent({ category: 'auth_failure', detail: sanitizeErrorForLog(err) });
    return noStoreJson({ error: err.message }, 403);
  }
  if (err instanceof GuardianNotFoundError) {
    return noStoreJson({ error: err.message }, 404);
  }
  if (err instanceof PayloadTooLargeError) {
    recordOperationalEvent({ category: 'payload_too_large', detail: sanitizeErrorForLog(err) });
    return noStoreJson({ error: err.message }, 413);
  }
  if (err instanceof GuardianConflictError || err instanceof StudentCredentialConflictError) {
    return noStoreJson({ error: err.message }, 409);
  }
  if (
    err instanceof InvalidGuardianInputError ||
    err instanceof InvalidIdentityInputError ||
    err instanceof InvalidStudentAuthInputError ||
    err instanceof CredentialPolicyError ||
    err instanceof InvalidJsonBodyError
  ) {
    return noStoreJson({ error: err.message }, 400);
  }

  const safeMsg = sanitizeErrorForLog(err);
  recordOperationalEvent({ category: 'unexpected_server_error', detail: safeMsg });
  console.error('[guardian-api] Unexpected error:', safeMsg);
  return noStoreJson(
    { error: 'An unexpected error occurred while processing the guardian request.' },
    500
  );
}
