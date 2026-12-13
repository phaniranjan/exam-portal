const ALLOWED_INTERNAL_ACTION_REGEX = /^\/(?:mocks|practice)\/[A-Za-z0-9_-]+$/;

/**
 * Validates that an API-provided action destination points strictly to an
 * allowed internal mock or practice route without external hosts, schemes,
 * path traversal, query parameters, or fragments.
 */
export function isSafeLearningPlanActionHref(rawHref: string | null | undefined): boolean {
  return sanitizeLearningPlanHref(rawHref) !== null;
}

export function sanitizeLearningPlanHref(
  rawHref: string | null | undefined
): string | null {
  if (typeof rawHref !== 'string') return null;
  const trimmed = rawHref.trim();
  if (!trimmed.startsWith('/') || trimmed.startsWith('//')) {
    return null;
  }
  if (!ALLOWED_INTERNAL_ACTION_REGEX.test(trimmed)) {
    return null;
  }

  try {
    const parsed = new URL(trimmed, 'https://exam-portal.local');
    if (parsed.origin !== 'https://exam-portal.local') {
      return null;
    }
    if (!ALLOWED_INTERNAL_ACTION_REGEX.test(parsed.pathname)) {
      return null;
    }
    return parsed.pathname;
  } catch {
    return null;
  }
}
