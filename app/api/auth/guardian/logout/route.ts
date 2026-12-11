import { NextResponse } from 'next/server';
import { clearGuardianSessionCookies } from '@/lib/guardianAuthServer';

export async function POST() {
  const res = NextResponse.json({ signedOut: true }, { status: 200 });
  clearGuardianSessionCookies(res);
  return res;
}
