import { Suspense } from 'react';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import StudentMocksClient from '@/components/mocks/StudentMocksClient';
import {
  authenticateStudentRequest,
  STUDENT_SESSION_COOKIE,
  StudentAuthConfigurationError,
} from '@/lib/studentAuthServer';
import { isServiceRoleConfigured, isSupabaseServerConfigured } from '@/lib/supabaseServer';
import { assertSafeStudentPayload } from '@/src/application/dto/serverAssertions';
import type { StudentMocksListDto } from '@/src/application/dto/studentMocks';
import {
  StudentAuthForbiddenError,
  StudentPinResetRequiredError,
  StudentSessionInvalidError,
} from '@/src/application/services/studentAuthService';
import { createStudentMocksService } from '@/src/infrastructure/supabase/studentMocksRepository';

async function StudentMocksLoader() {
  const cookieStore = await cookies();

  if (!isSupabaseServerConfigured() || !isServiceRoleConfigured()) {
    return (
      <StudentMocksClient
        initialData={null}
        initialError={{
          kind: 'unavailable',
          message:
            'The mock test portal is temporarily unavailable while exam services are being configured.',
        }}
      />
    );
  }

  const rawToken = cookieStore.get(STUDENT_SESSION_COOKIE)?.value;
  if (!rawToken || !rawToken.trim()) {
    redirect('/login?reason=session_required');
  }

  let data: StudentMocksListDto | null = null;
  let shouldRedirectToLogin = false;
  let forbiddenMessage: string | null = null;
  let unavailableMessage: string | null = null;

  try {
    const req = new Request('http://localhost/mocks', {
      headers: {
        cookie: `${STUDENT_SESSION_COOKIE}=${encodeURIComponent(rawToken)}`,
      },
    });
    const actor = await authenticateStudentRequest(req);
    const loaded = await createStudentMocksService().listMocks({
      expiresAt: actor.expiresAt,
      student: actor.student,
    });
    assertSafeStudentPayload(loaded);
    data = loaded;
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
        'The mock test portal is temporarily unavailable right now. Please try again later.';
    } else {
      unavailableMessage =
        'We could not load mock tests right now. Please try again in a moment.';
    }
  }

  if (shouldRedirectToLogin) {
    redirect('/login?reason=session_expired');
  }

  if (forbiddenMessage) {
    return (
      <StudentMocksClient
        initialData={null}
        initialError={{ kind: 'forbidden', message: forbiddenMessage }}
      />
    );
  }

  if (unavailableMessage || !data) {
    return (
      <StudentMocksClient
        initialData={null}
        initialError={{
          kind: 'unavailable',
          message:
            unavailableMessage ??
            'We could not load mock tests right now. Please try again in a moment.',
        }}
      />
    );
  }

  return <StudentMocksClient initialData={data} />;
}

export default function StudentMocksPage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen bg-slate-50 dark:bg-slate-950 flex items-center justify-center text-slate-600 dark:text-slate-400 text-sm font-medium">
          Loading mock tests...
        </div>
      }
    >
      <StudentMocksLoader />
    </Suspense>
  );
}
