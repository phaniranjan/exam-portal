const FORBIDDEN_SENSITIVE_KEYS = new Set<string>([
  'correct_option',
  'correctoption',
  'answer_key',
  'answerkey',
  'question_answer_keys',
  'explanation',
  'scoring_metadata',
  'scoringmetadata',
  'pinhash',
  'pin_hash',
  'tokenhash',
  'token_hash',
  'sessiontoken',
  'session_token',
  'activesessiontoken',
  'active_session_token',
  'refreshtoken',
  'refresh_token',
  'supabase_service_role_key',
  'servicerolekey',
  'service_role_key',
  'servicerole',
  'service_role',
  'lastjobid',
  'last_job_id',
  'lasterrordiagnostic',
  'last_error_diagnostic',
  'databaseurl',
  'database_url',
  'connectionstring',
  'connection_string',
  'password',
  'privatekey',
  'private_key',
  'apikey',
  'api_key',
  'geminiapikey',
  'gemini_api_key',
  'student_session_secret',
  'bearertoken',
  'bearer_token',
]);

const SENSITIVE_VALUE_PATTERNS: readonly RegExp[] = [
  /eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*/,
  /postgres(?:ql)?:\/\/[^:\s]+:[^@\s]+@/i,
  /sb_secret_[A-Za-z0-9_-]{8,}/,
  /AIza[0-9A-Za-z_-]{20,}/,
  /correct_option|question_answer_keys|SUPABASE_SERVICE_ROLE_KEY/i,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
];

function checkStringValueForSecrets(value: string, contextLabel: string): void {
  for (const pattern of SENSITIVE_VALUE_PATTERNS) {
    if (pattern.test(value)) {
      throw new Error(`Sensitive payload pattern detected in ${contextLabel}.`);
    }
  }
}

function walkAndValidateJson(node: unknown, contextLabel: string, depth: number): void {
  if (depth > 32) {
    throw new Error(`Response nesting limit exceeded while validating ${contextLabel}.`);
  }
  if (node === null || node === undefined) {
    return;
  }
  if (typeof node === 'string') {
    checkStringValueForSecrets(node, contextLabel);
    return;
  }
  if (typeof node === 'number' || typeof node === 'boolean') {
    return;
  }
  if (Array.isArray(node)) {
    for (const item of node) {
      walkAndValidateJson(item, contextLabel, depth + 1);
    }
    return;
  }
  if (typeof node === 'object') {
    for (const [key, val] of Object.entries(node as Record<string, unknown>)) {
      if (FORBIDDEN_SENSITIVE_KEYS.has(key.toLowerCase())) {
        throw new Error(`Forbidden sensitive key '${key}' detected in ${contextLabel}.`);
      }
      walkAndValidateJson(val, contextLabel, depth + 1);
    }
  }
}

/**
 * Pure framework-independent recursive operational response leak guard.
 * Never echoes raw bodies, secret values, or matched fragments in thrown errors.
 */
export function assertSafeOperationalResponse(rawBody: string, contextLabel: string): void {
  if (!rawBody) {
    return;
  }
  const trimmed = rawBody.trim();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      walkAndValidateJson(parsed, contextLabel, 0);
      return;
    } catch (err) {
      // Re-throw security errors produced by walkAndValidateJson; fall through only on non-JSON syntax error.
      if (
        err instanceof Error &&
        (err.message.includes('Forbidden sensitive key') ||
          err.message.includes('Sensitive payload pattern') ||
          err.message.includes('nesting limit'))
      ) {
        throw err;
      }
    }
  }

  checkStringValueForSecrets(rawBody, contextLabel);
  if (/service_role/i.test(rawBody)) {
    throw new Error(`Forbidden sensitive identifier detected in ${contextLabel}.`);
  }
}
