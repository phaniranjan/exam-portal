import 'server-only';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import {
  authenticateStudentRequest,
  STUDENT_SESSION_COOKIE,
  StudentAuthConfigurationError,
} from '@/lib/studentAuthServer';
import { isServiceRoleConfigured, isSupabaseServerConfigured } from '@/lib/supabaseServer';
import {
  assertSafeLearningPlanPayload,
  assertSafeStudentPayload,
} from '@/src/application/dto/serverAssertions';
import type { StudentDashboardDto } from '@/src/application/dto/studentDashboard';
import type { StudentLearningPlanPrioritiesDto } from '@/src/application/dto/studentLearningPlan';
import type { StudentSubjectAnalyticsDto } from '@/src/application/dto/studentSubjectAnalytics';
import type { UnifiedStudentAnalyticsResponseDto } from '@/src/application/dto/unifiedStudentAnalytics';
import {
  StudentAuthForbiddenError,
  StudentPinResetRequiredError,
  StudentSessionInvalidError,
} from '@/src/application/services/studentAuthService';
import { createStudentDashboardService } from '@/src/infrastructure/supabase/studentDashboardRepository';
import { createStudentLearningPlanServiceForUser } from '@/src/infrastructure/supabase/studentLearningPlanRepository';
import { createStudentSubjectAnalyticsServiceForUser } from '@/src/infrastructure/supabase/studentSubjectAnalyticsRepository';
import { createUnifiedStudentAnalyticsServiceForUser } from '@/src/infrastructure/supabase/unifiedStudentAnalyticsRepository';

export type DashboardSsrLoadResult =
  | {
      readonly ok: true;
      readonly dashboard: StudentDashboardDto;
      readonly subjectAnalytics: StudentSubjectAnalyticsDto | null;
      readonly subjectAnalyticsError: string | null;
      readonly unifiedAnalytics: UnifiedStudentAnalyticsResponseDto | null;
      readonly unifiedAnalyticsError: string | null;
      readonly learningPlan: StudentLearningPlanPrioritiesDto | null;
      readonly learningPlanError: string | null;
    }
  | {
      readonly ok: false;
      readonly kind: 'forbidden' | 'unavailable';
      readonly message: string;
    };

export async function loadStudentDashboardSsrData(): Promise<DashboardSsrLoadResult> {
  const cookieStore = await cookies();

  if (!isSupabaseServerConfigured() || !isServiceRoleConfigured()) {
    return {
      ok: false,
      kind: 'unavailable',
      message:
        'The student portal is temporarily unavailable while exam services are being configured.',
    };
  }

  const rawToken = cookieStore.get(STUDENT_SESSION_COOKIE)?.value;
  if (!rawToken || !rawToken.trim()) {
    redirect('/login?reason=session_required');
  }

  try {
    const req = new Request('http://localhost/dashboard', {
      headers: {
        cookie: `${STUDENT_SESSION_COOKIE}=${encodeURIComponent(rawToken)}`,
      },
    });
    const actor = await authenticateStudentRequest(req);

    const [loaded, analyticsOutcome, unifiedOutcome, learningPlanOutcome] =
      await Promise.all([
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
        createUnifiedStudentAnalyticsServiceForUser(actor.student.id)
          .getUnifiedAnalytics(actor.student, { limit: 5 })
          .then((data) => ({ ok: true as const, data }))
          .catch(() => ({
            ok: false as const,
            error: 'We could not load unified performance metrics right now.',
          })),
        createStudentLearningPlanServiceForUser(actor.student.id)
          .getLearningPriorities(actor.student, { examSlug: 'aissee' })
          .then((data) => ({ ok: true as const, data }))
          .catch(() => ({
            ok: false as const,
            error: 'We could not load your top learning priority right now.',
          })),
      ]);

    assertSafeStudentPayload(loaded, 'studentDashboard');

    let subjectAnalytics: StudentSubjectAnalyticsDto | null = null;
    let subjectAnalyticsError: string | null = null;
    if (analyticsOutcome.ok) {
      assertSafeStudentPayload(analyticsOutcome.data, 'studentSubjectAnalytics');
      subjectAnalytics = analyticsOutcome.data;
    } else {
      subjectAnalyticsError = analyticsOutcome.error;
    }

    let unifiedAnalytics: UnifiedStudentAnalyticsResponseDto | null = null;
    let unifiedAnalyticsError: string | null = null;
    if (unifiedOutcome.ok) {
      assertSafeStudentPayload(unifiedOutcome.data, 'unifiedStudentAnalytics');
      unifiedAnalytics = unifiedOutcome.data;
    } else {
      unifiedAnalyticsError = unifiedOutcome.error;
    }

    let learningPlan: StudentLearningPlanPrioritiesDto | null = null;
    let learningPlanError: string | null = null;
    if (learningPlanOutcome.ok) {
      assertSafeLearningPlanPayload(learningPlanOutcome.data);
      learningPlan = learningPlanOutcome.data;
    } else {
      learningPlanError = learningPlanOutcome.error;
    }

    return {
      ok: true,
      dashboard: loaded,
      subjectAnalytics,
      subjectAnalyticsError,
      unifiedAnalytics,
      unifiedAnalyticsError,
      learningPlan,
      learningPlanError,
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
          'The student portal is temporarily unavailable right now. Please try again later.',
      };
    }
    return {
      ok: false,
      kind: 'unavailable',
      message: 'We could not load your dashboard right now. Please try again in a moment.',
    };
  }
}
