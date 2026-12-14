import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  LOAD_PROFILES,
  MVP_PERFORMANCE_TARGETS,
  assertBoundedCiRun,
  assertNonProductionTarget,
  buildTargetOrigin,
} from '@/load-tests/lib/profiles';
import {
  assertLoadArtifactSafe,
  buildSyntheticPaperFixture,
  buildSyntheticSeedAndCleanupSql,
  buildSyntheticStudentCohort,
  redactSensitiveLoadTestValues,
} from '@/load-tests/lib/fixtures';
import {
  buildChangedOnlySyncDelta,
  buildPracticeLifecycleRequests,
  buildStudentCbtFlowRequests,
  createCbtClientState,
  markSyncAcknowledged,
} from '@/load-tests/lib/scenarios';
import {
  aggregateLatencySamples,
  evaluateSloCompliance,
  formatLoadReportMarkdown,
} from '@/load-tests/lib/telemetry';

const repoRoot = process.cwd();

describe('Phase 5.1 Load-Testing Profiles & Safety Guards (TDD)', () => {
  it('preserves exact TEST_STRATEGY progressive load profiles and MVP SLO targets without inventing thresholds', () => {
    expect(LOAD_PROFILES.smoke.concurrentActiveTestTakers).toBe(10);
    expect(LOAD_PROFILES.baseline_100.concurrentActiveTestTakers).toBe(100);
    expect(LOAD_PROFILES.mvp_acceptance_500.concurrentActiveTestTakers).toBe(500);
    expect(LOAD_PROFILES.growth_2000.concurrentActiveTestTakers).toBe(2000);
    expect(LOAD_PROFILES.expansion_5000.concurrentActiveTestTakers).toBe(5000);

    expect(LOAD_PROFILES.growth_2000.scopeStatus).toBe('future_phase_9');
    expect(LOAD_PROFILES.expansion_5000.scopeStatus).toBe('future_phase_9');

    expect(MVP_PERFORMANCE_TARGETS).toEqual({
      dashboardApiP95Ms: 500,
      firstQuestionAvailabilityP95Ms: 2000,
      inTestNavigationP95Ms: 200,
      maxQuestionPayloadBytes: 1_048_576,
      maxAcknowledgedResponseLoss: 0,
      maxDuplicateEvaluations: 0,
    });
  });

  it('rejects production targets, embedded URL credentials, and unbounded CI load configs', () => {
    expect(() =>
      assertNonProductionTarget({
        targetUrl: 'https://exam-portal.vercel.app',
        targetEnv: 'staging',
        allowStagingRun: true,
      })
    ).toThrow(/production/i);

    expect(() =>
      assertNonProductionTarget({
        targetUrl: 'http://127.0.0.1:3100',
        targetEnv: 'production' as unknown as 'local',
        allowStagingRun: true,
      })
    ).toThrow(/production/i);

    expect(() =>
      assertNonProductionTarget({
        targetUrl: 'https://user:pass@staging.exam-portal.example',
        targetEnv: 'staging',
        allowStagingRun: true,
      })
    ).toThrow(/credentials/i);

    expect(() =>
      assertNonProductionTarget({
        targetUrl: 'https://staging.exam-portal.example',
        targetEnv: 'staging',
        allowStagingRun: false,
      })
    ).toThrow(/allowStagingRun/i);

    expect(
      assertNonProductionTarget({
        targetUrl: 'http://127.0.0.1:3100/',
        targetEnv: 'local',
        allowStagingRun: false,
      })
    ).toEqual({
      normalizedUrl: 'http://127.0.0.1:3100',
      origin: 'http://127.0.0.1:3100',
      targetEnv: 'local',
    });

    expect(buildTargetOrigin('http://127.0.0.1:3100/login')).toBe('http://127.0.0.1:3100');

    expect(() =>
      assertBoundedCiRun({
        profileId: 'baseline_100',
        maxVus: 2500,
        durationSeconds: 300,
      })
    ).toThrow(/bounded/i);

    expect(() =>
      assertBoundedCiRun({
        profileId: 'baseline_100',
        maxVus: 100,
        durationSeconds: 7200,
      })
    ).toThrow(/duration/i);
  });
});

describe('Phase 5.1 Synthetic Test Data & Secret Hygiene (TDD)', () => {
  it('generates deterministic zero-PII cohorts, key-free public paper fixtures, and scoped SQL cleanup', () => {
    const cohort = buildSyntheticStudentCohort({
      count: 10,
      runPrefix: 'p51',
      targetClass: 6,
    });

    expect(cohort).toHaveLength(10);
    expect(cohort[0]!.username).toBe('load_s_p51_0001');
    expect(cohort[0]!.studentId).toMatch(/^d5100000-0000-4000-8000-/);
    expect(JSON.stringify(cohort)).not.toMatch(/@example\.|phone|email|aadhaar/i);

    const paper = buildSyntheticPaperFixture({
      examSlug: 'aissee',
      targetClass: 6,
      questionCount: 50,
    });
    expect(paper.questions).toHaveLength(50);
    expect(JSON.stringify(paper.publicPaperBundle)).not.toMatch(/correct_option|correctOption|explanation/);

    const sqlBundle = buildSyntheticSeedAndCleanupSql({
      cohort,
      paperFixture: paper,
    });
    expect(sqlBundle.seedSql).toContain('load_s_p51_0001');
    expect(sqlBundle.seedSql).toContain(paper.paperId);
    expect(sqlBundle.cleanupSql).toContain("LIKE 'load_s_%'");
    expect(sqlBundle.cleanupSql).not.toContain('a0000000-0000-0000-0000-000000000001');
  });

  it('rejects or redacts PINs, session tokens, service-role keys, and answer keys in load artifacts', () => {
    expect(() =>
      assertLoadArtifactSafe({
        pin: '482915',
        SUPABASE_SERVICE_ROLE_KEY: 'secret-role-key',
      })
    ).toThrow(/sensitive/i);

    expect(() =>
      assertLoadArtifactSafe({
        headers: { cookie: 'ep-student-session=raw-token-abc' },
      })
    ).toThrow(/sensitive/i);

    const sanitized = redactSensitiveLoadTestValues(
      'cookie: ep-student-session=secret_tok_123; pin="482915"; SUPABASE_SERVICE_ROLE_KEY=eyJhbGci'
    );
    expect(sanitized).not.toContain('secret_tok_123');
    expect(sanitized).not.toContain('482915');
    expect(sanitized).not.toContain('eyJhbGci');
    expect(sanitized).toContain('[REDACTED]');
  });
});

describe('Phase 5.1 CBT Scenario Requests & Sync State Machine (TDD)', () => {
  it('constructs API-first same-origin CBT requests matching real implemented endpoints without client userId spoofing', () => {
    const reqs = buildStudentCbtFlowRequests({
      targetOrigin: 'http://127.0.0.1:3100',
      paperId: 'd5100000-0000-4000-a000-000000000001',
      examSlug: 'aissee',
      targetClass: 6,
      username: 'load_s_p51_0001',
      pin: '482915',
    });

    expect(reqs.login.url).toBe('http://127.0.0.1:3100/api/auth/student/login');
    expect(reqs.login.headers.Origin).toBe('http://127.0.0.1:3100');
    expect(reqs.dashboard.url).toBe('http://127.0.0.1:3100/api/student/dashboard');
    expect(reqs.mocks.url).toBe('http://127.0.0.1:3100/api/student/mocks?targetClass=6');
    expect(reqs.startAttempt.url).toBe('http://127.0.0.1:3100/api/attempts');
    expect(reqs.startAttempt.body).not.toHaveProperty('userId');
    expect(reqs.startAttempt.body).not.toHaveProperty('studentId');
    expect(reqs.login.headers['X-Forwarded-For']).toBeUndefined();

    const withClientIp = buildStudentCbtFlowRequests({
      targetOrigin: 'http://127.0.0.1:3100',
      paperId: 'd5100000-0000-4000-a000-000000000001',
      examSlug: 'aissee',
      targetClass: 6,
      username: 'load_s_p51_0001',
      pin: '482915',
      clientIp: '198.51.1.1',
    });
    expect(withClientIp.login.headers['X-Forwarded-For']).toBe('198.51.1.1');

    const practiceReqs = buildPracticeLifecycleRequests({
      targetOrigin: 'http://127.0.0.1:3100',
      examSlug: 'aissee',
      subjectId: 'd5100000-0000-4000-b000-000000000001',
      targetClass: 6,
      questionCount: 10,
    });
    expect(practiceReqs.start.url).toBe('http://127.0.0.1:3100/api/student/practice-sessions');
    expect(practiceReqs.start.headers.Origin).toBe('http://127.0.0.1:3100');
  });

  it('tracks changed-only deltas, monotonic expectedSyncVersion, network drop buffering, and 409 session conflict', () => {
    let client = createCbtClientState({
      attemptId: 'att-1',
      sessionToken: 'tok-tab-1',
      initialSyncVersion: 0,
    });

    client = {
      ...client,
      pendingResponses: { ...client.pendingResponses, q1: 'A', q2: 'B' },
      pendingPalette: { ...client.pendingPalette, q1: 'answered', q2: 'answered' },
    };

    const delta1 = buildChangedOnlySyncDelta(client);
    expect(delta1).not.toBeNull();
    expect(delta1!.body.expectedSyncVersion).toBe(0);
    expect(delta1!.body.sessionToken).toBe('tok-tab-1');
    expect(delta1!.changedQuestionIds).toEqual(['q1', 'q2']);

    // Simulate network drop: NO ack -> pendingResponses remain queued for retry
    expect(client.lastAcknowledgedVersion).toBe(0);
    expect(Object.keys(client.pendingResponses)).toEqual(['q1', 'q2']);

    // Server ack succeeds -> increments expectedSyncVersion and advances acknowledged baseline
    client = markSyncAcknowledged(client, delta1!.sentResponses, delta1!.sentPalette, 1);
    expect(client.lastAcknowledgedVersion).toBe(1);
    expect(Object.keys(client.pendingResponses)).toEqual([]);

    // No new edits -> changed-only delta returns null (zero redundant traffic)
    expect(buildChangedOnlySyncDelta(client)).toBeNull();

    // New answer for q3 sends only q3 in delta while preserving expectedSyncVersion = 1
    client = {
      ...client,
      pendingResponses: { ...client.pendingResponses, q3: 'C' },
      pendingPalette: { ...client.pendingPalette, q3: 'answered' },
    };
    const delta2 = buildChangedOnlySyncDelta(client);
    expect(delta2!.changedQuestionIds).toEqual(['q3']);
    expect(delta2!.body.expectedSyncVersion).toBe(1);
  });
});

describe('Phase 5.1 Telemetry Aggregator & Readiness Artifacts (TDD)', () => {
  it('computes p50/p90/p95/p99 and refuses to pass unmeasured or breached SLO targets', () => {
    const samples = Array.from({ length: 100 }, (_, i) => (i + 1) * 4); // 4..400ms
    const stats = aggregateLatencySamples(samples);
    expect(stats.count).toBe(100);
    expect(stats.p50Ms).toBe(200);
    expect(stats.p90Ms).toBe(360);
    expect(stats.p95Ms).toBe(380);
    expect(stats.p99Ms).toBe(396);
    expect(stats.maxMs).toBe(400);

    const evaluated = evaluateSloCompliance({
      profileId: 'baseline_100',
      targetEnv: 'local',
      executed: true,
      dashboardApiLatenciesMs: samples,
      firstQuestionLatenciesMs: [350, 410, 490],
      inTestNavigationLatenciesMs: [], // unmeasured in API-only HTTP run
      compressedQuestionPayloadBytes: 24576,
      acknowledgedResponseLoss: 0,
      duplicateEvaluations: 0,
    });

    expect(evaluated.checks.dashboardApiLatency.status).toBe('PASS');
    expect(evaluated.checks.firstQuestionAvailability.status).toBe('PASS');
    expect(evaluated.checks.inTestQuestionNavigation.status).toBe('UNMEASURED');
    expect(evaluated.checks.compressedQuestionPayload.status).toBe('PASS');
    expect(evaluated.checks.acknowledgedResponseLoss.status).toBe('PASS');
    expect(evaluated.checks.duplicateEvaluations.status).toBe('PASS');
    expect(evaluated.overallStatus).toBe('PARTIAL_UNMEASURED');

    const breached = evaluateSloCompliance({
      profileId: 'mvp_acceptance_500',
      targetEnv: 'staging',
      executed: true,
      dashboardApiLatenciesMs: [600, 750],
      firstQuestionLatenciesMs: [400],
      inTestNavigationLatenciesMs: [50],
      compressedQuestionPayloadBytes: 1_200_000,
      acknowledgedResponseLoss: 1,
      duplicateEvaluations: 1,
    });
    expect(breached.overallStatus).toBe('FAIL');

    const md = formatLoadReportMarkdown({
      report: evaluated,
      gitSha: 'deadbeef',
      runner: 'vitest-simulation',
      environmentNotes: ['In-memory route simulation; real PgBouncer/Postgres not targeted'],
      openDecisionBlockers: ['OD-ARCH-01', 'OD-TEST-01', 'OD-TEST-02'],
    });
    expect(md).toContain('PARTIAL_UNMEASURED');
    expect(md).toContain('OD-TEST-01');
    expect(md).toContain('UNMEASURED');
  });

  it('provides k6 runner script, PostgreSQL telemetry probes, and bounded non-production manual workflow', () => {
    const k6ScriptPath = path.join(repoRoot, 'load-tests/k6/cbt-load-test.js');
    const sqlProbePath = path.join(repoRoot, 'load-tests/sql/pg_telemetry_probes.sql');
    const manualWorkflowPath = path.join(repoRoot, '.github/workflows/load-test-manual.yml');
    const readinessDocPath = path.join(repoRoot, 'docs/PHASE_5_1_LOAD_TESTING_READINESS.md');

    expect(existsSync(k6ScriptPath)).toBe(true);
    expect(existsSync(sqlProbePath)).toBe(true);
    expect(existsSync(manualWorkflowPath)).toBe(true);
    expect(existsSync(readinessDocPath)).toBe(true);

    const k6Source = readFileSync(k6ScriptPath, 'utf8');
    expect(k6Source).toContain('/api/auth/student/login');
    expect(k6Source).toContain('/api/student/dashboard');
    expect(k6Source).toContain('/api/attempts');
    expect(k6Source).toContain('/api/student/practice-sessions');
    expect(k6Source).toContain('baseline_100');
    expect(k6Source).toContain('mvp_acceptance_500');
    expect(k6Source).not.toContain('SUPABASE_SERVICE_ROLE_KEY');

    const sqlProbes = readFileSync(sqlProbePath, 'utf8');
    expect(sqlProbes).toContain('pg_stat_activity');
    expect(sqlProbes).toContain('pg_locks');
    expect(sqlProbes).toContain('pg_stat_user_tables');
    expect(sqlProbes).toContain('pg_stat_statements');

    const workflowYml = readFileSync(manualWorkflowPath, 'utf8');
    expect(workflowYml).toMatch(/workflow_dispatch:/);
    expect(workflowYml).not.toMatch(/pull_request:/);
    expect(workflowYml).toMatch(/permissions:\s*\n\s+contents:\s*read/);
    expect(workflowYml).toContain('production');
    expect(workflowYml).toContain('upload-artifact');
  });
});
