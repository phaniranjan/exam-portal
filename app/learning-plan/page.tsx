import { Suspense } from 'react';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import StudentLearningPlanClient from '@/components/learning-plan/StudentLearningPlanClient';
import {
  authenticateStudentRequest,
  STUDENT_SESSION_COOKIE,
  StudentAuthConfigurationError,
} from '@/lib/studentAuthServer';
import { isServiceRoleConfigured, isSupabaseServerConfigured } from '@/lib/supabaseServer';
import { assertSafeLearningPlanPayload } from '@/src/application/dto/serverAssertions';
import type { StudentLearningPlanPrioritiesDto } from '@/src/application/dto/studentLearningPlan';
import {
  StudentAuthForbiddenError,
  StudentPinResetRequiredError,
  StudentSessionInvalidError,
} from '@/src/application/services/studentAuthService';
import {
  LearningPlanExamClassMismatchError,
  LearningPlanUnsupportedExamError,
} from '@/src/application/services/studentLearningPlanService';
import { createStudentLearningPlanServiceForUser } from '@/src/infrastructure/supabase/studentLearningPlanRepository';

async function StudentLearningPlanLoader() {
  const cookieStore = await cookies();

  if (!isSupabaseServerConfigured() || !isServiceRoleConfigured()) {
    return (
      <StudentLearningPlanClient
        initialPlan={null}
        initialError={{
          kind: 'unavailable',
          message:
            'Your learning plan is temporarily unavailable while exam services are being configured.',
        }}
      />
    );
  }

  const rawToken = cookieStore.get(STUDENT_SESSION_COOKIE)?.value;
  if (!rawToken || !rawToken.trim()) {
    redirect('/login?reason=session_required');
  }

  let plan: StudentLearningPlanPrioritiesDto | null = null;
  let shouldRedirectToLogin = false;
  let forbiddenMessage: string | null = null;
  let unavailableMessage: string | null = null;

  try {
    const req = new Request('http://localhost/learning-plan', {
      headers: {
        cookie: `${STUDENT_SESSION_COOKIE}=${encodeURIComponent(rawToken)}`,
      },
    });
    const actor = await authenticateStudentRequest(req);
    const loaded = await createStudentLearningPlanServiceForUser(
      actor.student.id
    ).getLearningPriorities(actor.student, {
      examSlug: 'aissee',
    });
    assertSafeLearningPlanPayload(loaded);
    plan = loaded;
  } catch (err) {
    if (err instanceof StudentSessionInvalidError) {
      shouldRedirectToLogin = true;
    } else if (
      err instanceof StudentAuthForbiddenError ||
      err instanceof StudentPinResetRequiredError
    ) {
      forbiddenMessage =
        'Your student account access is currently paused. Please ask your parent or guardian to review consent or reset your PIN.';
    } else if (
      err instanceof LearningPlanUnsupportedExamError ||
      err instanceof LearningPlanExamClassMismatchError
    ) {
      unavailableMessage = err.message;
    } else if (err instanceof StudentAuthConfigurationError) {
      unavailableMessage =
        'Your learning plan is temporarily unavailable right now. Please try again later.';
    } else {
      unavailableMessage =
        'We could not load your learning plan right now. Please try again in a moment.';
    }
  }

  if (shouldRedirectToLogin) {
    redirect('/login?reason=session_expired');
  }

  if (forbiddenMessage) {
    return (
      <StudentLearningPlanClient
        initialPlan={null}
        initialError={{ kind: 'forbidden', message: forbiddenMessage }}
      />
    );
  }

  if (unavailableMessage || !plan) {
    return (
      <StudentLearningPlanClient
        initialPlan={null}
        initialError={{
          kind: 'unavailable',
          message:
            unavailableMessage ??
            'We could not load your learning plan right now. Please try again in a moment.',
        }}
      />
    );
  }

  return <StudentLearningPlanClient initialPlan={plan} />;
}

export default function StudentLearningPlanPage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen bg-slate-50 dark:bg-slate-950 flex items-center justify-center text-slate-600 dark:text-slate-400 text-sm font-medium">
          Loading learning plan...
        </div>
      }
    >
      <StudentLearningPlanLoader />
    </Suspense>
  );
}
