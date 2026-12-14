import { NextResponse } from 'next/server';

export async function GET() {
  const commitSha =
    process.env.GIT_COMMIT_SHA?.trim() ||
    process.env.NEXT_PUBLIC_APP_COMMIT_SHA?.trim() ||
    null;
  const environment = process.env.APP_ENV?.trim() || process.env.NODE_ENV || 'development';

  return NextResponse.json(
    {
      status: 'ok',
      service: 'exam-portal',
      environment,
      commitSha,
      timestamp: new Date().toISOString(),
    },
    {
      status: 200,
      headers: {
        'Cache-Control': 'no-store',
      },
    }
  );
}
