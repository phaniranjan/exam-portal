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

const FORBIDDEN_SESSION_TOKEN_KEYS = new Set([
  'activeSessionToken',
  'active_session_token',
  'rawSessionToken',
  'sessionToken',
  'session_token',
  'tokenHash',
  'token_hash',
  'pinHash',
  'pin_hash',
]);

const FORBIDDEN_STUDENT_PAYLOAD_KEYS = new Set([
  ...FORBIDDEN_PUBLIC_KEYS,
  ...FORBIDDEN_SESSION_TOKEN_KEYS,
]);

const FORBIDDEN_LEARNING_PLAN_KEYS = new Set([
  ...FORBIDDEN_STUDENT_PAYLOAD_KEYS,
  'questionId',
  'question_id',
  'questionVersionId',
  'question_version_id',
  'questionText',
  'question_text',
  'options',
  'aiConfidenceScore',
  'ai_confidence_score',
]);

const FORBIDDEN_INGESTION_REPORT_KEYS = new Set([
  ...FORBIDDEN_STUDENT_PAYLOAD_KEYS,
  'suggestedCorrectOption',
  'suggested_correct_option',
  'suggestedExplanation',
  'suggested_explanation',
  'rawExtractionJson',
  'raw_extraction_json',
  'storageObjectPath',
  'storage_object_path',
  'signedPageImageUrl',
  'signedDiagramUrl',
  'pageImagePath',
  'page_image_path',
  'croppedDiagramPath',
  'cropped_diagram_path',
]);

function assertNoForbiddenKeys(
  value: unknown,
  forbiddenKeys: ReadonlySet<string>,
  currentPath = 'root'
): void {
  if (value === null || typeof value !== 'object') {
    return;
  }

  if (Array.isArray(value)) {
    value.forEach((item, index) =>
      assertNoForbiddenKeys(item, forbiddenKeys, `${currentPath}[${index}]`)
    );
    return;
  }

  for (const [key, nested] of Object.entries(value)) {
    if (forbiddenKeys.has(key)) {
      throw new Error(
        `Forbidden secret or sensitive field "${key}" detected at ${currentPath}.${key}`
      );
    }
    assertNoForbiddenKeys(nested, forbiddenKeys, `${currentPath}.${key}`);
  }
}

/**
 * Recursively asserts that no answer-key, explanation, or privileged secret keys
 * are present on a student-facing payload before crossing the RSC/API boundary.
 */
export function assertNoAnswerKeyLeak(value: unknown, currentPath = 'root'): void {
  assertNoForbiddenKeys(value, FORBIDDEN_PUBLIC_KEYS, currentPath);
}

/**
 * Recursively asserts that no session tokens, attempt concurrency tokens, or credential
 * digests are exposed on dashboard/results payloads.
 */
export function assertNoSessionTokenLeak(value: unknown, currentPath = 'root'): void {
  assertNoForbiddenKeys(value, FORBIDDEN_SESSION_TOKEN_KEYS, currentPath);
}

/**
 * Enforces both answer-key and session-token leak checks on student dashboard/catalog payloads.
 */
export function assertSafeStudentPayload(value: unknown, currentPath = 'root'): void {
  assertNoForbiddenKeys(value, FORBIDDEN_STUDENT_PAYLOAD_KEYS, currentPath);
}

/**
 * Enforces strict secret, answer-key, question-ID, and question-content exclusion
 * on pre-practice Learning Plan priority payloads.
 */
export function assertSafeLearningPlanPayload(value: unknown, currentPath = 'root'): void {
  assertNoForbiddenKeys(value, FORBIDDEN_LEARNING_PLAN_KEYS, currentPath);
}

/**
 * Enforces zero leakage of answer keys, raw Gemini extraction JSON, private storage paths,
 * signed URLs, or credentials on ingestion quality reports and audit timelines.
 */
export function assertSafeIngestionReportPayload(value: unknown, currentPath = 'root'): void {
  assertNoForbiddenKeys(value, FORBIDDEN_INGESTION_REPORT_KEYS, currentPath);
}

/**
 * Enforces zero leakage of answer keys, raw extraction JSON, storage paths, signed URLs,
 * or secrets on Content Coverage & Readiness API/SSR payloads.
 */
export function assertSafeCoverageReportPayload(value: unknown, currentPath = 'root'): void {
  assertNoForbiddenKeys(value, FORBIDDEN_INGESTION_REPORT_KEYS, currentPath);
}
