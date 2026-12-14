import { NextResponse } from 'next/server';
import { isStudentAuthServiceConfigured } from '@/lib/studentAuthServer';
import {
  createPublicServerSupabaseClient,
  isServiceRoleConfigured,
  isSupabaseServerConfigured,
} from '@/lib/supabaseServer';

const READY_DB_PROBE_TIMEOUT_MS = 1500;

async function probeDatabaseWithTimeout(): Promise<boolean> {
  const client = createPublicServerSupabaseClient();
  if (!client) {
    return false;
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const queryPromise = Promise.resolve(client.from('exams').select('id').limit(1))
      .then(({ error }) => !error)
      .catch(() => false);
    const timeoutPromise = new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(false), READY_DB_PROBE_TIMEOUT_MS);
    });
    return await Promise.race([queryPromise, timeoutPromise]);
  } catch {
    return false;
  } finally {
    if (timer) {
      clearTimeout(timer);
    }
  }
}

export async function GET() {
  const supabaseConfigured = isSupabaseServerConfigured();
  const serviceRoleConfigured = isServiceRoleConfigured();
  const studentSessionConfigured = isStudentAuthServiceConfigured();

  const databaseReachable =
    supabaseConfigured && serviceRoleConfigured && studentSessionConfigured
      ? await probeDatabaseWithTimeout()
      : false;

  const ready =
    supabaseConfigured &&
    serviceRoleConfigured &&
    studentSessionConfigured &&
    databaseReachable;

  return NextResponse.json(
    {
      status: ready ? 'ready' : 'not_ready',
      service: 'exam-portal',
      timestamp: new Date().toISOString(),
      checks: {
        supabaseConfigured,
        serviceRoleConfigured,
        studentSessionConfigured,
        databaseReachable,
      },
    },
    {
      status: ready ? 200 : 503,
      headers: {
        'Cache-Control': 'no-store',
      },
    }
  );
}
