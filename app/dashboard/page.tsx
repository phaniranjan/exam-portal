import { Suspense } from 'react';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import StudentDashboardClient from '@/components/dashboard/StudentDashboardClient';
import {
  authenticateStudentRequest,
  STUDENT_SESSION_COOKIE,
  StudentAuthConfigurationError,
} from '@/lib/studentAuthServer';
import { isServiceRoleConfigured, isSupabaseServerConfigured } from '@/lib/supabaseServer';
import { assertSafeStudentPayload } from '@/src/application/dto/serverAssertions';
import type { StudentDashboardDto } from '@/src/application/dto/studentDashboard';
import type { StudentSubjectAnalyticsDto } from '@/src/application/dto/studentSubjectAnalytics';
import {
  StudentAuthForbiddenError,
  StudentPinResetRequiredError,
  StudentSessionInvalidError,
} from '@/src/application/services/studentAuthService';
import { createStudentDashboardService } from '@/src/infrastructure/supabase/studentDashboardRepository';
import { createStudentSubjectAnalyticsServiceForUser } from '@/src/infrastructure/supabase/studentSubjectAnalyticsRepository';

async function StudentDashboardLoader() {
  const cookieStore = await cookies();

  if (!isSupabaseServerConfigured() || !isServiceRoleConfigured()) {
    return (
      <StudentDashboardClient
        initialDashboard={null}
        initialError={{
          kind: 'unavailable',
          message:
            'The student portal is temporarily unavailable while exam services are being configured.',
        }}
      />
    );
  }

  const rawToken = cookieStore.get(STUDENT_SESSION_COOKIE)?.value;

  if (!rawToken || !rawToken.trim()) {
    redirect('/login?reason=session_required');
  }

  let dashboard: StudentDashboardDto | null = null;
  let subjectAnalytics: StudentSubjectAnalyticsDto | null = null;
  let subjectAnalyticsError: string | null = null;
  let shouldRedirectToLogin = false;
  let forbiddenMessage: string | null = null;
  let unavailableMessage: string | null = null;

  try {
    const req = new Request('http://localhost/dashboard', {
      headers: {
        cookie: `${STUDENT_SESSION_COOKIE}=${encodeURIComponent(rawToken)}`,
      },
    });
    const actor = await authenticateStudentRequest(req);
    const [loaded, analyticsOutcome] = await Promise.all([
      createStudentDashboardService().getDashboard({
        expiresAt: actor.expiresAt,
        student: actor.student,
      }),
      createStudentSubjectAnalyticsServiceForUser(actor.student.id)
        .getSubjectAnalytics(actor.student)
        .then((data) => ({ ok: true as const, data }))
        .catch(() => ({
          ok: false as const,
          error: 'We could not load subject-wise analytics right now.',
        })),
    ]);
    assertSafeStudentPayload(loaded);
    if (analyticsOutcome.ok) {
      assertSafeStudentPayload(analyticsOutcome.data);
      subjectAnalytics = analyticsOutcome.data;
    } else {
      subjectAnalyticsError = analyticsOutcome.error;
    }
    dashboard = loaded;
  } catch (err) {
    if (err instanceof StudentSessionInvalidError) {
      shouldRedirectToLogin = true;
    } else if (
      err instanceof StudentAuthForbiddenError ||
      err instanceof StudentPinResetRequiredError
    ) {
      forbiddenMessage =
        'Your student account access is currently paused. Please ask your parent or guardian to review consent or reset your PIN.';
    } else if (err instanceof StudentAuthConfigurationError) {
      unavailableMessage =
        'The student portal is temporarily unavailable right now. Please try again later.';
    } else {
      unavailableMessage =
        'We could not load your dashboard right now. Please try again in a moment.';
    }
  }

  if (shouldRedirectToLogin) {
    redirect('/login?reason=session_expired');
  }

  if (forbiddenMessage) {
    return (
      <StudentDashboardClient
        initialDashboard={null}
        initialError={{ kind: 'forbidden', message: forbiddenMessage }}
      />
    );
  }

  if (unavailableMessage || !dashboard) {
    return (
      <StudentDashboardClient
        initialDashboard={null}
        initialError={{
          kind: 'unavailable',
          message:
            unavailableMessage ??
            'We could not load your dashboard right now. Please try again in a moment.',
        }}
      />
    );
  }

  return (
    <StudentDashboardClient
      initialDashboard={dashboard}
      initialSubjectAnalytics={subjectAnalytics}
      initialSubjectAnalyticsError={subjectAnalyticsError}
    />
  );
}

export default function StudentDashboardPage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen flex items-center justify-center bg-slate-50 dark:bg-slate-950">
          <div className="flex flex-col items-center space-y-3">
            <div className="w-8 h-8 border-4 border-blue-600 border-t-transparent rounded-full animate-spin" />
            <p className="text-sm font-medium text-slate-600 dark:text-slate-400">
              Loading your study dashboard...
            </p>
          </div>
        </div>
      }
    >
      <StudentDashboardLoader />
    </Suspense>
  );
}
