import 'server-only';
import { NextResponse } from 'next/server';
import { AuthenticationError, AuthorizationError } from '@/lib/authServer';
import {
  GuardianConflictError,
  GuardianForbiddenError,
  GuardianNotFoundError,
  InvalidGuardianInputError,
  OnboardingDisabledError,
} from '@/src/application/services/guardianOnboardingService';
import {
  ConsentDomainError,
  InvalidIdentityInputError,
} from '@/src/domain/identity';

export function toGuardianErrorResponse(err: unknown): NextResponse {
  if (err instanceof AuthenticationError) {
    return NextResponse.json({ error: err.message }, { status: 401 });
  }
  if (
    err instanceof AuthorizationError ||
    err instanceof GuardianForbiddenError ||
    err instanceof OnboardingDisabledError ||
    err instanceof ConsentDomainError
  ) {
    return NextResponse.json({ error: err.message }, { status: 403 });
  }
  if (err instanceof GuardianNotFoundError) {
    return NextResponse.json({ error: err.message }, { status: 404 });
  }
  if (err instanceof GuardianConflictError) {
    return NextResponse.json({ error: err.message }, { status: 409 });
  }
  if (err instanceof InvalidGuardianInputError || err instanceof InvalidIdentityInputError) {
    return NextResponse.json({ error: err.message }, { status: 400 });
  }

  console.error('[guardian-api] Unexpected error:', err instanceof Error ? err.message : 'Unknown error');
  return NextResponse.json(
    { error: 'An unexpected error occurred while processing the guardian request.' },
    { status: 500 }
  );
}
