import 'server-only';

/**
 * Redacts credentials, tokens, PostgreSQL URLs, PINs, and passwords from diagnostic
 * log text so server logs never expose student PII or authentication secrets.
 */
export function redactSensitiveLogText(rawText: string): string {
  let out = rawText;
  out = out.replace(/postgres(?:ql)?:\/\/[^\s'"]+/gi, 'postgresql://[REDACTED]');
  out = out.replace(/ep-student-session=[^\s;,'"]+/gi, 'ep-student-session=[REDACTED]');
  out = out.replace(/sb-(?:access|refresh)-token=[^\s;,'"]+/gi, 'sb-token=[REDACTED]');
  out = out.replace(
    /\bBearer\s+[A-Za-z0-9\-_=.]+/gi,
    'Bearer [REDACTED]'
  );
  out = out.replace(
    /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}\b/g,
    '[REDACTED_JWT]'
  );
  out = out.replace(
    /\b(SUPABASE_SERVICE_ROLE_KEY|STUDENT_SESSION_SECRET)\s*[:=]\s*[^\s,;'"`]+/gi,
    '$1=[REDACTED]'
  );
  out = out.replace(
    /\b(pin|password|sessionToken|rawSessionToken|secret)["']?\s*[:=]\s*["']?[^\s,;'"`]+["']?/gi,
    '$1=[REDACTED]'
  );
  return out;
}

export function sanitizeErrorForLog(err: unknown): string {
  if (err instanceof Error) {
    const codeProp =
      'code' in err && typeof (err as { code?: unknown }).code === 'string'
        ? ` [code=${(err as { code: string }).code}]`
        : '';
    return `${err.name}${codeProp}: ${redactSensitiveLogText(err.message || 'Unknown error')}`;
  }
  if (err && typeof err === 'object' && 'message' in err) {
    const msg = String((err as { message?: unknown }).message ?? 'Unknown error');
    return redactSensitiveLogText(msg);
  }
  return redactSensitiveLogText(String(err ?? 'Unknown error'));
}
