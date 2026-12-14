import { describe, expect, it } from 'vitest';
import {
  buildTelemetryHeaders,
  validateRuntimeConfig,
  type RuntimeConfigInput,
} from '@/src/infrastructure/config/runtimeConfig';

function baseStagingInput(overrides: Partial<RuntimeConfigInput> = {}): RuntimeConfigInput {
  return {
    APP_ENV: 'staging',
    NODE_ENV: 'production',
    APP_ORIGIN: 'https://staging.example.org',
    NEXT_PUBLIC_SUPABASE_URL: 'https://staging-proj-ref.supabase.co',
    NEXT_PUBLIC_SUPABASE_ANON_KEY: 'anon-key-staging-0123456789abcdef',
    SUPABASE_SERVICE_ROLE_KEY: 'srv-role-staging-0123456789abcdef0123456789',
    STUDENT_SESSION_SECRET: 'staging-session-hmac-secret-at-least-32-bytes',
    ALLOW_UNAUTHENTICATED_DEMO: 'false',
    EXAM_PORTAL_TRUSTED_PROXY_MODE: 'none',
    OBSERVABILITY_WEBHOOK_URL: 'https://telemetry.example.org/ingest',
    OBSERVABILITY_BEARER_TOKEN: 'obs-bearer-secret-token',
    ...overrides,
  };
}

describe('Phase 5.4 runtime configuration validation (TDD)', () => {
  it('accepts a strictly separated HTTPS staging configuration without leaking secrets in summary', () => {
    const result = validateRuntimeConfig(baseStagingInput());
    expect(result.valid).toBe(true);
    expect(result.appEnv).toBe('staging');
    expect(result.errors).toEqual([]);
    expect(result.summary.hasTelemetrySink).toBe(true);
    expect(JSON.stringify(result)).not.toContain('srv-role-staging');
    expect(JSON.stringify(result)).not.toContain('staging-session-hmac-secret');
    expect(JSON.stringify(result)).not.toContain('obs-bearer-secret-token');
  });

  it('rejects placeholder Supabase URLs, short session secrets, insecure HTTP origins, and production hostnames in staging', () => {
    const result = validateRuntimeConfig(
      baseStagingInput({
        APP_ORIGIN: 'http://staging.example.org',
        NEXT_PUBLIC_SUPABASE_URL: 'https://your-project.supabase.co',
        STUDENT_SESSION_SECRET: 'too-short',
        ALLOW_UNAUTHENTICATED_DEMO: 'true',
      })
    );

    expect(result.valid).toBe(false);
    expect(result.errors).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/APP_ORIGIN.*https/i),
        expect.stringMatching(/NEXT_PUBLIC_SUPABASE_URL.*placeholder/i),
        expect.stringMatching(/STUDENT_SESSION_SECRET.*32/i),
        expect.stringMatching(/ALLOW_UNAUTHENTICATED_DEMO/i),
      ])
    );

    const prodLeakResult = validateRuntimeConfig(
      baseStagingInput({
        APP_ORIGIN: 'https://exam-portal.in',
      })
    );
    expect(prodLeakResult.valid).toBe(false);
    expect(prodLeakResult.errors.join(' ')).toMatch(/protected production/i);
  });

  it('requires valid hop bounds when EXAM_PORTAL_TRUSTED_PROXY_MODE=xff_rightmost and validates HTTPS telemetry URLs', () => {
    const badProxy = validateRuntimeConfig(
      baseStagingInput({
        EXAM_PORTAL_TRUSTED_PROXY_MODE: 'xff_rightmost',
        EXAM_PORTAL_TRUSTED_PROXY_HOPS: '0',
        OBSERVABILITY_WEBHOOK_URL: 'http://insecure.example.org/hook',
      })
    );
    expect(badProxy.valid).toBe(false);
    expect(badProxy.errors).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/EXAM_PORTAL_TRUSTED_PROXY_HOPS/i),
        expect.stringMatching(/OBSERVABILITY_WEBHOOK_URL.*https/i),
      ])
    );
  });

  it('requires distinct service-role and session secrets and rejects deprecated Gemini models when worker vars are checked', () => {
    const reusedSecret = validateRuntimeConfig(
      baseStagingInput({
        STUDENT_SESSION_SECRET: 'srv-role-staging-0123456789abcdef0123456789',
        GEMINI_MODEL: 'gemini-2.0-flash',
      }),
      { requireWorkerVars: true }
    );

    expect(reusedSecret.valid).toBe(false);
    expect(reusedSecret.errors).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/STUDENT_SESSION_SECRET.*distinct/i),
        expect.stringMatching(/DATABASE_URL|SUPABASE_DB_URL/i),
        expect.stringMatching(/GEMINI_API_KEY/i),
        expect.stringMatching(/GEMINI_MODEL.*deprecated/i),
      ])
    );

    expect(buildTelemetryHeaders('obs-bearer-secret-token')).toEqual({
      'Content-Type': 'application/json',
      Authorization: 'Bearer obs-bearer-secret-token',
    });
  });
});
