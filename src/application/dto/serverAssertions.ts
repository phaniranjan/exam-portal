import 'server-only';

const FORBIDDEN_PUBLIC_KEYS = new Set([
  'correct_option',
  'correctOption',
  'explanation',
  'explanation_image_url',
  'question_answer_keys',
  'revision_number',
  'is_current',
  'prepared_by',
  'approved_by',
  'approved_at',
  'pinHash',
  'pin_hash',
  'tokenHash',
  'token_hash',
  'rawSessionToken',
  'SUPABASE_SERVICE_ROLE_KEY',
  'NEXT_PUBLIC_SUPABASE_SERVICE_ROLE_KEY',
]);

/**
 * Recursively asserts that no answer-key, explanation, or privileged secret keys
 * are present on a student-facing payload before crossing the RSC/API boundary.
 */
export function assertNoAnswerKeyLeak(value: unknown, currentPath = 'root'): void {
  if (value === null || typeof value !== 'object') {
    return;
  }

  if (Array.isArray(value)) {
    value.forEach((item, index) => assertNoAnswerKeyLeak(item, `${currentPath}[${index}]`));
    return;
  }

  for (const [key, nested] of Object.entries(value)) {
    if (FORBIDDEN_PUBLIC_KEYS.has(key)) {
      throw new Error(
        `Forbidden secret or answer-key field "${key}" detected at ${currentPath}.${key}`
      );
    }
    assertNoAnswerKeyLeak(nested, `${currentPath}.${key}`);
  }
}
