import { NextRequest, NextResponse } from 'next/server';
import { authenticateAdminRequest } from '@/lib/adminAuthServer';
import { toAdminErrorResponse } from '@/lib/adminHttpError';
import { assertSameOriginForCookieMutation } from '@/lib/authServer';
import { assertSafeStudentPayload } from '@/src/application/dto/serverAssertions';
import {
  InvalidAdminInputError,
  type QuestionLifecycleAction,
} from '@/src/domain/admin';
import { createAdminFoundationService } from '@/src/infrastructure/supabase/adminRepository';

const VALID_ACTIONS: readonly QuestionLifecycleAction[] = [
  'submit_for_review',
  'approve',
  'reject',
  'return_to_draft',
  'publish',
  'retire',
];

export async function POST(
  req: NextRequest,
  context: { readonly params: Promise<{ versionId: string }> }
) {
  try {
    assertSameOriginForCookieMutation(req);
    const principal = await authenticateAdminRequest(req, 'view_admin_portal');
    const { versionId } = await context.params;

    const body = (await req.json().catch(() => ({}))) as {
      action?: unknown;
      reviewNotes?: unknown;
    };
    const action = typeof body.action === 'string' ? body.action.trim() : '';
    if (!VALID_ACTIONS.includes(action as QuestionLifecycleAction)) {
      throw new InvalidAdminInputError(`Invalid lifecycle action "${action}".`);
    }

    const updated = await createAdminFoundationService(
      principal.id
    ).transitionQuestionVersionLifecycle(principal, {
      versionId: versionId ?? '',
      action: action as QuestionLifecycleAction,
      reviewNotes: typeof body.reviewNotes === 'string' ? body.reviewNotes : null,
    });
    assertSafeStudentPayload(updated);

    return NextResponse.json(
      { version: updated },
      { status: 200, headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (err) {
    return toAdminErrorResponse(err);
  }
}
