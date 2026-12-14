import 'server-only';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import {
  authenticateStudentRequest,
  STUDENT_SESSION_COOKIE,
  StudentAuthConfigurationError,
} from '@/lib/studentAuthServer';
import { isServiceRoleConfigured, isSupabaseServerConfigured } from '@/lib/supabaseServer';
import { assertSafeStudentPayload } from '@/src/application/dto/serverAssertions';
import type { UnifiedStudentAnalyticsResponseDto } from '@/src/application/dto/unifiedStudentAnalytics';
import {
  StudentAuthForbiddenError,
  StudentPinResetRequiredError,
  StudentSessionInvalidError,
} from '@/src/application/services/studentAuthService';
import { createUnifiedStudentAnalyticsServiceForUser } from '@/src/infrastructure/supabase/unifiedStudentAnalyticsRepository';

export type AnalyticsSsrLoadResult =
  | {
      readonly ok: true;
      readonly analytics: UnifiedStudentAnalyticsResponseDto;
    }
  | {
      readonly ok: false;
      readonly kind: 'forbidden' | 'unavailable';
      readonly message: string;
    };

export async function loadStudentAnalyticsSsrData(): Promise<AnalyticsSsrLoadResult> {
  const cookieStore = await cookies();

  if (!isSupabaseServerConfigured() || !isServiceRoleConfigured()) {
    return {
      ok: false,
      kind: 'unavailable',
      message:
        'Unified analytics is temporarily unavailable while exam services are being configured.',
    };
  }

  const rawToken = cookieStore.get(STUDENT_SESSION_COOKIE)?.value;
  if (!rawToken || !rawToken.trim()) {
    redirect('/login?reason=session_required');
  }

  try {
    const req = new Request('http://localhost/analytics', {
      headers: {
        cookie: `${STUDENT_SESSION_COOKIE}=${encodeURIComponent(rawToken)}`,
      },
    });
    const actor = await authenticateStudentRequest(req);
    const analytics = await createUnifiedStudentAnalyticsServiceForUser(
      actor.student.id
    ).getUnifiedAnalytics(actor.student, { limit: 20 });

    assertSafeStudentPayload(analytics, 'unifiedStudentAnalytics');

    return {
      ok: true,
      analytics,
    };
  } catch (err) {
    if (err instanceof StudentSessionInvalidError) {
      redirect('/login?reason=session_expired');
    }
    if (
      err instanceof StudentAuthForbiddenError ||
      err instanceof StudentPinResetRequiredError
    ) {
      return {
        ok: false,
        kind: 'forbidden',
        message:
          'Your student account access is currently paused. Please ask your parent or guardian to review consent or reset your PIN.',
      };
    }
    if (err instanceof StudentAuthConfigurationError) {
      return {
        ok: false,
        kind: 'unavailable',
        message:
          'Unified analytics is temporarily unavailable right now. Please try again later.',
      };
    }
    return {
      ok: false,
      kind: 'unavailable',
      message: 'We could not load your unified analytics right now. Please try again in a moment.',
    };
  }
}
