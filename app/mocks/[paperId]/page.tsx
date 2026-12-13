import { Suspense } from 'react';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import MockInstructionsClient from '@/components/mocks/MockInstructionsClient';
import {
  authenticateStudentRequest,
  STUDENT_SESSION_COOKIE,
  StudentAuthConfigurationError,
} from '@/lib/studentAuthServer';
import { isServiceRoleConfigured, isSupabaseServerConfigured } from '@/lib/supabaseServer';
import { assertSafeStudentPayload } from '@/src/application/dto/serverAssertions';
import type { StudentMockDetailDto } from '@/src/application/dto/studentMocks';
import {
  StudentAuthForbiddenError,
  StudentPinResetRequiredError,
  StudentSessionInvalidError,
} from '@/src/application/services/studentAuthService';
import { PublishedMockNotFoundError } from '@/src/application/services/studentMocksService';
import { createStudentMocksService } from '@/src/infrastructure/supabase/studentMocksRepository';

interface PageProps {
  params: Promise<{ paperId: string }>;
}

async function MockInstructionsLoader({ params }: PageProps) {
  const { paperId } = await params;
  const cookieStore = await cookies();

  if (!isSupabaseServerConfigured() || !isServiceRoleConfigured()) {
    return (
      <MockInstructionsClient
        initialDetail={null}
        paperId={paperId}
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

  let detail: StudentMockDetailDto | null = null;
  let shouldRedirectToLogin = false;
  let notFoundMessage: string | null = null;
  let forbiddenMessage: string | null = null;
  let unavailableMessage: string | null = null;

  try {
    const req = new Request(`http://localhost/mocks/${encodeURIComponent(paperId)}`, {
      headers: {
        cookie: `${STUDENT_SESSION_COOKIE}=${encodeURIComponent(rawToken)}`,
      },
    });
    const actor = await authenticateStudentRequest(req);
    const loaded = await createStudentMocksService().getMockDetail({
      paperId,
      expiresAt: actor.expiresAt,
      student: actor.student,
    });
    assertSafeStudentPayload(loaded);
    detail = loaded;
  } catch (err) {
    if (err instanceof StudentSessionInvalidError) {
      shouldRedirectToLogin = true;
    } else if (err instanceof PublishedMockNotFoundError) {
      notFoundMessage =
        'This mock test is no longer published or available for your class.';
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
        'We could not load this mock test right now. Please try again in a moment.';
    }
  }

  if (shouldRedirectToLogin) {
    redirect('/login?reason=session_expired');
  }

  if (notFoundMessage) {
    return (
      <MockInstructionsClient
        initialDetail={null}
        paperId={paperId}
        initialError={{ kind: 'not_found', message: notFoundMessage }}
      />
    );
  }

  if (forbiddenMessage) {
    return (
      <MockInstructionsClient
        initialDetail={null}
        paperId={paperId}
        initialError={{ kind: 'forbidden', message: forbiddenMessage }}
      />
    );
  }

  if (unavailableMessage || !detail) {
    return (
      <MockInstructionsClient
        initialDetail={null}
        paperId={paperId}
        initialError={{
          kind: 'unavailable',
          message:
            unavailableMessage ??
            'We could not load this mock test right now. Please try again in a moment.',
        }}
      />
    );
  }

  return <MockInstructionsClient initialDetail={detail} paperId={paperId} />;
}

export default function MockInstructionsPage({ params }: PageProps) {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen bg-slate-50 dark:bg-slate-950 flex items-center justify-center text-slate-600 dark:text-slate-400 text-sm font-medium">
          Loading mock instructions...
        </div>
      }
    >
      <MockInstructionsLoader params={params} />
    </Suspense>
  );
}
