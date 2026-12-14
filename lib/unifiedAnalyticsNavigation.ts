const ALLOWED_UNIFIED_DETAIL_REGEX =
  /^\/(?:results\/[A-Za-z0-9_-]+|practice\/session\/[A-Za-z0-9_-]+)$/;

/**
 * Validates that an API-provided activity detail destination points strictly to
 * an allowed internal /results/[attemptId] or /practice/session/[sessionId] path
 * without external origins, query parameters, fragments, or path traversal.
 */
export function sanitizeUnifiedDetailHref(
  rawHref: string | null | undefined
): string | null {
  if (typeof rawHref !== 'string') return null;
  const trimmed = rawHref.trim();
  if (!trimmed.startsWith('/') || trimmed.startsWith('//')) {
    return null;
  }
  if (!ALLOWED_UNIFIED_DETAIL_REGEX.test(trimmed)) {
    return null;
  }

  try {
    const parsed = new URL(trimmed, 'https://exam-portal.local');
    if (parsed.origin !== 'https://exam-portal.local') {
      return null;
    }
    if (!ALLOWED_UNIFIED_DETAIL_REGEX.test(parsed.pathname)) {
      return null;
    }
    return parsed.pathname;
  } catch {
    return null;
  }
}
