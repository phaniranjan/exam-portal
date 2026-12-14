import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  LOAD_PROFILES,
  MVP_PERFORMANCE_TARGETS,
  assertBoundedCiRun,
  assertNonProductionTarget,
  buildTargetOrigin,
  getScenarioVuAllocation,
} from '@/load-tests/lib/profiles';
import {
  assertLoadArtifactSafe,
  buildSyntheticCleanupSql,
  buildSyntheticPaperFixture,
  buildSyntheticSeedSql,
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

describe('Phase 5.1 Load-Testing Profiles, Allowlist & VU Budgets (TDD)', () => {
  it('preserves exact TEST_STRATEGY profiles, enforces exact total VU budgets without overflow, and allocates disjoint scenario ranges', () => {
    expect(LOAD_PROFILES.smoke.concurrentActiveTestTakers).toBe(10);
    expect(LOAD_PROFILES.baseline_100.concurrentActiveTestTakers).toBe(100);
    expect(LOAD_PROFILES.mvp_acceptance_500.concurrentActiveTestTakers).toBe(500);
    expect(LOAD_PROFILES.growth_2000.concurrentActiveTestTakers).toBe(2000);
    expect(LOAD_PROFILES.expansion_5000.concurrentActiveTestTakers).toBe(5000);

    // Finding 3: Total peak VUs must never exceed the profile's advertised cohort (e.g. 500 must stay <= 500, not 550)
    for (const id of ['smoke', 'baseline_100', 'mvp_acceptance_500'] as const) {
      const alloc = getScenarioVuAllocation(id);
      expect(alloc.cbtVus + alloc.practiceVus).toBe(
        LOAD_PROFILES[id].concurrentActiveTestTakers
      );
      expect(alloc.cbtStudentIndexStart).toBe(1);
      expect(alloc.cbtStudentIndexEnd).toBe(alloc.cbtVus);
      expect(alloc.practiceStudentIndexStart).toBe(alloc.cbtVus + 1);
      expect(alloc.practiceStudentIndexEnd).toBe(alloc.totalVus);
    }

    expect(MVP_PERFORMANCE_TARGETS).toEqual({
      dashboardApiP95Ms: 500,
      firstQuestionAvailabilityP95Ms: 2000,
      inTestNavigationP95Ms: 200,
      maxQuestionPayloadBytes: 1_048_576,
      maxAcknowledgedResponseLoss: 0,
      maxDuplicateEvaluations: 0,
    });
  });

  it('enforces explicit approved-targets allowlist instead of trusting arbitrary staging hostnames or operator labels', () => {
    const allowlistPath = path.join(repoRoot, 'load-tests/config/approved-targets.json');
    expect(existsSync(allowlistPath)).toBe(true);

    // Custom domain not in approved-targets.json must be rejected even if targetEnv='staging' and allowStagingRun=true
    expect(() =>
      assertNonProductionTarget({
        targetUrl: 'https://custom-live-domain.example.com',
        targetEnv: 'staging',
        allowStagingRun: true,
      })
    ).toThrow(/allowlist|approved/i);

    expect(() =>
      assertNonProductionTarget({
        targetUrl: 'https://exam-portal.vercel.app',
        targetEnv: 'staging',
        allowStagingRun: true,
      })
    ).toThrow(/production|allowlist/i);

    expect(() =>
      assertNonProductionTarget({
        targetUrl: 'http://127.0.0.1:3100',
        targetEnv: 'production' as unknown as 'local',
        allowStagingRun: true,
      })
    ).toThrow(/production/i);

    expect(() =>
      assertNonProductionTarget({
        targetUrl: 'https://user:pass@127.0.0.1:3100',
        targetEnv: 'local',
        allowStagingRun: false,
      })
    ).toThrow(/credentials/i);

    // Explicitly passing an approved staging origin from allowlist + confirmation succeeds
    const stagingApproved = assertNonProductionTarget({
      targetUrl: 'https://staging-sim.exam-portal.invalid',
      targetEnv: 'staging',
      allowStagingRun: true,
      stagingAllowlistOverride: ['https://staging-sim.exam-portal.invalid'],
    });
    expect(stagingApproved.origin).toBe('https://staging-sim.exam-portal.invalid');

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
  });
});

describe('Phase 5.1 Run-Scoped Synthetic Fixtures & Fail-Closed Cleanup (TDD)', () => {
  it('isolates UUID namespaces per runPrefix and scopes teardown strictly to explicit run manifest IDs', () => {
    const cohortA = buildSyntheticStudentCohort({
      count: 5,
      runPrefix: 'run_alpha_01',
      targetClass: 6,
    });
    const cohortB = buildSyntheticStudentCohort({
      count: 5,
      runPrefix: 'run_beta_02',
      targetClass: 6,
    });

    // Finding 2: Different runs must never share student or guardian UUIDs
    expect(cohortA[0]!.studentId).not.toBe(cohortB[0]!.studentId);
    expect(cohortA[0]!.guardianId).not.toBe(cohortB[0]!.guardianId);
    expect(cohortA[0]!.username).toBe('load_s_run_alpha_01_0001');
    expect(cohortA[0]!.studentId).toMatch(/^d5[0-9a-f]{6}-0000-4000-8000-/);
    expect(JSON.stringify(cohortA)).not.toMatch(/@example\.|phone|email|aadhaar/i);

    const paperA = buildSyntheticPaperFixture({
      examSlug: 'aissee',
      targetClass: 6,
      questionCount: 50,
      runPrefix: 'run_alpha_01',
    });
    const paperB = buildSyntheticPaperFixture({
      examSlug: 'aissee',
      targetClass: 6,
      questionCount: 50,
      runPrefix: 'run_beta_02',
    });
    expect(paperA.paperId).not.toBe(paperB.paperId);
    expect(paperA.examId).not.toBe(paperB.examId);
    expect(paperA.examSlug).not.toBe(paperB.examSlug);
    expect(paperA.examSlug).toMatch(/^load-[a-z0-9]+-aissee$/);
    expect(paperA.questions[0]!.id).not.toBe(paperB.questions[0]!.id);
    expect(paperA.questions).toHaveLength(50);
    expect(JSON.stringify(paperA.publicPaperBundle)).not.toMatch(
      /correct_option|correctOption|explanation/
    );

    const seeded = buildSyntheticSeedSql({
      runId: 'run_alpha_01',
      cohort: cohortA,
      paperFixture: paperA,
    });
    expect(seeded.manifest.runId).toBe('run_alpha_01');
    expect(seeded.manifest.examId).toBe(paperA.examId);
    expect(seeded.manifest.examSlug).toBe(paperA.examSlug);
    expect(seeded.manifest.studentIds).toHaveLength(5);
    expect(seeded.seedSql).toContain('load_s_run_alpha_01_0001');
    expect(seeded.seedSql).not.toMatch(/ON CONFLICT/i);
    expect(seeded.seedSql).toContain("SET LOCAL lock_timeout = '5s';");
    expect(seeded.seedSql).toContain("pg_advisory_xact_lock(hashtext('ep-load-run-seed'), hashtext('run_alpha_01'))");
    expect(seeded.seedSql).toContain('DO $$');
    expect(seeded.seedSql).toContain("USING ERRCODE = 'P0409'");
    expect(seeded.seedSql).toContain('public.exams');
    expect(seeded.seedSql).toContain('public.test_papers');
    expect(seeded.seedSql).toContain("'CURATED_CUSTOM'");
    expect(seeded.seedSql).toContain('public.profiles');
    expect(seeded.seedSql).toContain('public.student_credentials');

    // Teardown uses explicit manifest IDs + ownership check — NEVER broad LIKE 'load_s_%'
    const cleanupSql = buildSyntheticCleanupSql(seeded.manifest);
    expect(cleanupSql).toContain("SET LOCAL lock_timeout = '5s';");
    expect(cleanupSql).toContain("pg_advisory_xact_lock(hashtext('ep-load-run-seed'), hashtext('run_alpha_01'))");
    expect(cleanupSql).not.toContain("LIKE 'load_s_%'");
    expect(cleanupSql).toContain(cohortA[0]!.studentId);
    expect(cleanupSql).toContain(paperA.paperId);
    expect(cleanupSql).toContain(paperA.examId);
    expect(cleanupSql).toContain(paperA.examSlug);
    expect(cleanupSql).toContain('DELETE FROM public.exams');
    expect(cleanupSql).toContain('load_s_run_alpha_01_%');

    // Fail closed if manifest contains any non-synthetic ID or invalid exam ownership
    expect(() =>
      buildSyntheticCleanupSql({
        ...seeded.manifest,
        studentIds: ['a0000000-0000-0000-0000-000000000001'],
      })
    ).toThrow(/non-synthetic|ownership/i);

    expect(() =>
      buildSyntheticCleanupSql({
        ...seeded.manifest,
        examId: 'a0000000-0000-0000-0000-000000000001',
      })
    ).toThrow(/non-synthetic|ownership/i);

    expect(() =>
      buildSyntheticCleanupSql({
        ...seeded.manifest,
        examSlug: 'aissee',
      })
    ).toThrow(/ownership|slug/i);

    expect(() =>
      buildSyntheticCleanupSql({
        ...seeded.manifest,
        studentIds: [],
      })
    ).toThrow(/empty|manifest/i);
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

describe('Phase 5.1 CBT Scenarios, Network Modes & Forwarding Guardrails (TDD)', () => {
  it('defaults to shared_nat_school (no X-Forwarded-For spoofing) and gates distributed_clients mode explicitly', () => {
    // Finding 6 & 7: Default requests must never inject spoofed X-Forwarded-For headers
    const defaultReqs = buildStudentCbtFlowRequests({
      targetOrigin: 'http://127.0.0.1:3100',
      paperId: 'd5000001-0000-4000-a000-000000000001',
      examSlug: 'aissee',
      targetClass: 6,
      username: 'load_s_p51_0001',
      pin: '482915',
    });

    expect(defaultReqs.login.url).toBe('http://127.0.0.1:3100/api/auth/student/login');
    expect(defaultReqs.login.headers.Origin).toBe('http://127.0.0.1:3100');
    expect(defaultReqs.login.headers['X-Forwarded-For']).toBeUndefined();
    expect(defaultReqs.startAttempt.body).not.toHaveProperty('userId');
    expect(defaultReqs.startAttempt.body).not.toHaveProperty('studentId');

    // Supplying clientIp without explicit distributedClientsProxySimulated flag must throw
    expect(() =>
      buildStudentCbtFlowRequests({
        targetOrigin: 'http://127.0.0.1:3100',
        paperId: 'd5000001-0000-4000-a000-000000000001',
        examSlug: 'aissee',
        targetClass: 6,
        username: 'load_s_p51_0001',
        pin: '482915',
        clientIp: '198.51.1.1',
      })
    ).toThrow(/distributed_clients|forwarding/i);

    const distributedReqs = buildStudentCbtFlowRequests({
      targetOrigin: 'http://127.0.0.1:3100',
      paperId: 'd5000001-0000-4000-a000-000000000001',
      examSlug: 'aissee',
      targetClass: 6,
      username: 'load_s_p51_0001',
      pin: '482915',
      networkMode: 'distributed_clients',
      clientIp: '198.51.1.1',
    });
    expect(distributedReqs.login.headers['X-Forwarded-For']).toBe('198.51.1.1');

    const practiceReqs = buildPracticeLifecycleRequests({
      targetOrigin: 'http://127.0.0.1:3100',
      examSlug: 'aissee',
      subjectId: 'd5000001-0000-4000-b000-000000000001',
      targetClass: 6,
      questionCount: 10,
    });
    expect(practiceReqs.start.url).toBe('http://127.0.0.1:3100/api/student/practice-sessions');
  });

  it('tracks changed-only deltas, monotonic expectedSyncVersion, network drop buffering, and ack advances', () => {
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
    expect(delta1!.changedQuestionIds).toEqual(['q1', 'q2']);

    client = markSyncAcknowledged(client, delta1!.sentResponses, delta1!.sentPalette, 1);
    expect(client.lastAcknowledgedVersion).toBe(1);
    expect(Object.keys(client.pendingResponses)).toEqual([]);
    expect(buildChangedOnlySyncDelta(client)).toBeNull();
  });
});

describe('Phase 5.1 Sync Durability Telemetry, k6 Hardening & Workflow Contracts (TDD)', () => {
  it('distinguishes unacknowledged/rejected syncs from true loss and fails closed on non-zero unacknowledged syncs', () => {
    const samples = Array.from({ length: 100 }, (_, i) => (i + 1) * 4);
    const stats = aggregateLatencySamples(samples);
    expect(stats.p50Ms).toBe(200);
    expect(stats.p95Ms).toBe(380);
    expect(stats.p99Ms).toBe(396);

    // Finding 1: Even if acknowledgedResponseLoss === 0, unacknowledgedSyncRequests > 0 MUST FAIL SLO
    const unackedSyncFailure = evaluateSloCompliance({
      profileId: 'baseline_100',
      targetEnv: 'staging',
      executed: true,
      dashboardApiLatenciesMs: samples,
      firstQuestionLatenciesMs: [350, 410],
      inTestNavigationLatenciesMs: [50, 60],
      compressedQuestionPayloadBytes: 24576,
      acknowledgedResponseLoss: 0,
      unacknowledgedSyncRequests: 3,
      duplicateEvaluations: 0,
    });
    expect(unackedSyncFailure.checks.acknowledgedResponseLoss.status).toBe('FAIL');
    expect(unackedSyncFailure.overallStatus).toBe('FAIL');

    const md = formatLoadReportMarkdown({
      report: evaluateSloCompliance({
        profileId: 'baseline_100',
        targetEnv: 'local',
        executed: true,
        dashboardApiLatenciesMs: samples,
        firstQuestionLatenciesMs: [350],
        inTestNavigationLatenciesMs: [],
        compressedQuestionPayloadBytes: 24576,
        acknowledgedResponseLoss: 0,
        unacknowledgedSyncRequests: 0,
        duplicateEvaluations: 0,
      }),
      gitSha: 'deadbeef',
      runner: 'vitest-simulation',
      environmentNotes: ['In-process route simulation; real PgBouncer/Postgres not targeted'],
      openDecisionBlockers: ['OD-ARCH-01', 'OD-TEST-01', 'OD-TEST-02'],
    });
    expect(md).toContain('PARTIAL_UNMEASURED');
    expect(md).toContain('UNMEASURED');
  });

  it('hardens k6 script against false-zero sync metrics, shared accounts, VU overflow, and unapproved targets', () => {
    const k6ScriptPath = path.join(repoRoot, 'load-tests/k6/cbt-load-test.js');
    const sqlProbePath = path.join(repoRoot, 'load-tests/sql/pg_telemetry_probes.sql');
    const manualWorkflowPath = path.join(repoRoot, '.github/workflows/load-test-manual.yml');
    const allowlistPath = path.join(repoRoot, 'load-tests/config/approved-targets.json');

    expect(existsSync(k6ScriptPath)).toBe(true);
    expect(existsSync(sqlProbePath)).toBe(true);
    expect(existsSync(manualWorkflowPath)).toBe(true);
    expect(existsSync(allowlistPath)).toBe(true);

    const k6Source = readFileSync(k6ScriptPath, 'utf8');
    // Finding 1: Explicit sync breakdown & zero-unacknowledged threshold
    expect(k6Source).toContain('sync_requests_total');
    expect(k6Source).toContain('sync_acknowledged_total');
    expect(k6Source).toContain('sync_conflicts_total');
    expect(k6Source).toContain('sync_rejections_total');
    expect(k6Source).toContain('sync_retries_total');
    expect(k6Source).toContain('unacknowledged_sync_requests');
    expect(k6Source).toContain('acknowledged_response_loss');

    // Finding 3: Disjoint VU allocation totaling profile cap (90+10=100, 450+50=500)
    expect(k6Source).toContain('k6/execution');
    expect(k6Source).toContain('cbtVus: 450, practiceVus: 50');
    expect(k6Source).toContain('cbtVus: 90, practiceVus: 10');

    // Finding 4: Allowlist enforcement inside k6 itself
    expect(k6Source).toContain('approved-targets.json');
    expect(k6Source).not.toContain('SUPABASE_SERVICE_ROLE_KEY');

    // Finding 5 + Re-review: k6 requires non-empty evaluated answerKey evidence and distinguishes HTTP replay vs DB uniqueness
    expect(k6Source).toContain('questionOrder');
    expect(k6Source).toContain('questionOptionOrders');
    expect(k6Source).toContain('http.batch');
    expect(k6Source).toContain('r1.answerKey.length > 0');
    expect(k6Source).toContain('submit_missing_answer_key_evidence');
    expect(k6Source).toContain('http_duplicate_submit_mismatch');
    expect(k6Source).toContain('REQUIRES_SQL_POST_CHECK');

    // Finding 6: Network modes (shared_nat_school vs distributed_clients)
    expect(k6Source).toContain('shared_nat_school');
    expect(k6Source).toContain('distributed_clients');

    const sqlProbes = readFileSync(sqlProbePath, 'utf8');
    expect(sqlProbes).toContain('pg_stat_activity');
    expect(sqlProbes).toContain('pg_locks');
    expect(sqlProbes).toContain('attempt_evaluations');

    const workflowYml = readFileSync(manualWorkflowPath, 'utf8');
    expect(workflowYml).toMatch(/workflow_dispatch:/);
    expect(workflowYml).not.toMatch(/pull_request:/);
    expect(workflowYml).toContain('approved-targets.json');
    expect(workflowYml).toContain('network_mode');
  });
});

describe('Phase 5.2 Live Staging Readiness, Schema Seed, Scenarios & Reporting Contracts (TDD)', () => {
  it('validates safe runId slugs, enforces fail-closed BLOCKED status for unapproved staging targets, and builds stage schedules', async () => {
    const profiles = await import('@/load-tests/lib/profiles');

    expect(profiles.validateLoadRunId('p52_smoke_01')).toBe('p52_smoke_01');
    expect(() => profiles.validateLoadRunId('')).toThrow(/runId/i);
    expect(() => profiles.validateLoadRunId('UPPER_RUN')).toThrow(/runId/i);
    expect(() => profiles.validateLoadRunId('bad__run')).toThrow(/runId/i);
    expect(() => profiles.validateLoadRunId('this_run_id_is_way_too_long_1234')).toThrow(/runId/i);

    const allowlist = JSON.parse(
      readFileSync(path.join(repoRoot, 'load-tests/config/approved-targets.json'), 'utf8')
    ) as { approvedStagingTargets: unknown[] };
    expect(allowlist.approvedStagingTargets).toEqual([]);

    const blockedStaging = profiles.evaluateStagingExecutionReadiness({
      targetEnv: 'staging',
      targetUrl: 'https://staging.exam-portal.invalid',
      allowStagingRun: true,
    });
    expect(blockedStaging.ready).toBe(false);
    expect(blockedStaging.status).toBe('BLOCKED');
    expect(blockedStaging.blockers).toEqual(
      expect.arrayContaining(['OD-TEST-02', 'OD-ARCH-01', 'OD-TEST-01'])
    );

    const localReady = profiles.evaluateStagingExecutionReadiness({
      targetEnv: 'local',
      targetUrl: 'http://127.0.0.1:3100',
      allowStagingRun: false,
    });
    expect(localReady.ready).toBe(true);
    expect(localReady.status).toBe('READY');

    const schedule = profiles.buildLoadStageSchedule('baseline_100', {
      durationSeconds: 120,
    });
    expect(schedule.rampUpSeconds).toBeGreaterThan(0);
    expect(schedule.steadyStateSeconds).toBeGreaterThan(0);
    expect(schedule.rampDownSeconds).toBeGreaterThan(0);
    expect(schedule.rampUpSeconds + schedule.steadyStateSeconds + schedule.rampDownSeconds).toBe(
      120
    );
    expect(schedule.perRequestTimeoutMs).toBeGreaterThanOrEqual(5000);
  });

  it('seeds complete exam bank with verifiable Argon2id PIN hash and evaluates post-cleanup verification fail-closed', async () => {
    const fixtures = await import('@/load-tests/lib/fixtures');
    const { verify } = await import('@node-rs/argon2');

    const pinValid = await verify(
      fixtures.DEFAULT_SYNTHETIC_PIN_ARGON2ID_HASH,
      fixtures.getSyntheticDefaultPin(),
      { algorithm: 2, memoryCost: 19456, timeCost: 2, parallelism: 1, outputLen: 32 }
    );
    expect(pinValid).toBe(true);

    const cohort = fixtures.buildSyntheticStudentCohort({
      count: 3,
      runPrefix: 'p52full',
      targetClass: 6,
    });
    const paper = fixtures.buildSyntheticPaperFixture({
      examSlug: 'aissee',
      targetClass: 6,
      questionCount: 5,
      runPrefix: 'p52full',
    });

    const fullSeed = fixtures.buildSyntheticSeedSql({
      runId: 'p52full',
      cohort,
      paperFixture: paper,
      includeQuestionBank: true,
    });
    expect(fullSeed.manifest.subjectId).toBe(paper.subjectId);
    expect(fullSeed.manifest.sectionId).toBeDefined();
    expect(fullSeed.manifest.questionIds).toHaveLength(5);
    expect(fullSeed.manifest.questionVersionIds).toHaveLength(5);
    expect(fullSeed.seedSql).toContain('public.subjects');
    expect(fullSeed.seedSql).toContain('public.exam_sections');
    expect(fullSeed.seedSql).toContain('public.questions');
    expect(fullSeed.seedSql).toContain('public.question_versions');
    expect(fullSeed.seedSql).toContain('public.question_answer_keys');
    expect(fullSeed.seedSql).toContain('public.test_paper_questions');

    const verifySql = fixtures.buildSyntheticCleanupVerificationSql(fullSeed.manifest);
    for (const col of [
      'remaining_profiles',
      'remaining_user_roles',
      'remaining_credentials',
      'remaining_auth_sessions',
      'remaining_consent_records',
      'remaining_guardian_student_links',
      'remaining_exams',
      'remaining_subjects',
      'remaining_exam_sections',
      'remaining_test_papers',
      'remaining_passages',
      'remaining_questions',
      'remaining_test_paper_questions',
      'remaining_user_attempts',
      'immutable_question_versions',
      'immutable_question_answer_keys',
      'immutable_attempt_evaluations',
      'immutable_attempt_evaluation_items',
      'immutable_practice_sessions',
      'immutable_practice_session_items',
    ]) {
      expect(verifySql).toContain(col);
    }

    const cleanEval = fixtures.evaluateCleanupVerification({
      remaining_profiles: 0,
      remaining_user_roles: 0,
      remaining_credentials: 0,
      remaining_auth_sessions: 0,
      remaining_consent_records: 0,
      remaining_guardian_student_links: 0,
      remaining_exams: 0,
      remaining_subjects: 0,
      remaining_exam_sections: 0,
      remaining_test_papers: 0,
      remaining_passages: 0,
      remaining_questions: 0,
      remaining_test_paper_questions: 0,
      remaining_user_attempts: 0,
      immutable_question_versions: 0,
      immutable_question_answer_keys: 0,
      immutable_attempt_evaluations: 0,
      immutable_attempt_evaluation_items: 0,
      immutable_practice_sessions: 0,
      immutable_practice_session_items: 0,
    });
    expect(cleanEval.verifiedClean).toBe(true);
    expect(cleanEval.status).toBe('VERIFIED');

    const leaked = fixtures.evaluateCleanupVerification({
      remaining_profiles: 2,
      remaining_user_roles: 0,
      remaining_credentials: 2,
      remaining_auth_sessions: 0,
      remaining_consent_records: 0,
      remaining_guardian_student_links: 0,
      remaining_exams: 0,
      remaining_subjects: 0,
      remaining_exam_sections: 0,
      remaining_test_papers: 0,
      remaining_passages: 0,
      remaining_questions: 0,
      remaining_test_paper_questions: 0,
      remaining_user_attempts: 0,
      immutable_question_versions: 0,
      immutable_question_answer_keys: 0,
      immutable_attempt_evaluations: 1,
      immutable_attempt_evaluation_items: 0,
      immutable_practice_sessions: 0,
      immutable_practice_session_items: 0,
    });
    expect(leaked.verifiedClean).toBe(false);
    expect(leaked.status).toBe('FAILED');
    expect(leaked.mutableResidualCount).toBe(4);
    expect(leaked.immutableResidualCount).toBe(1);
    expect(leaked.requiresEphemeralDbReset).toBe(true);

    const immutableOnly = fixtures.evaluateCleanupVerification({
      remaining_profiles: 0,
      remaining_user_roles: 0,
      remaining_credentials: 0,
      remaining_auth_sessions: 0,
      remaining_consent_records: 0,
      remaining_guardian_student_links: 0,
      remaining_exams: 0,
      remaining_subjects: 0,
      remaining_exam_sections: 0,
      remaining_test_papers: 0,
      remaining_passages: 0,
      remaining_questions: 0,
      remaining_test_paper_questions: 0,
      remaining_user_attempts: 0,
      immutable_question_versions: 5,
      immutable_question_answer_keys: 5,
      immutable_attempt_evaluations: 2,
      immutable_attempt_evaluation_items: 10,
      immutable_practice_sessions: 1,
      immutable_practice_session_items: 2,
    });
    expect(immutableOnly.verifiedClean).toBe(false);
    expect(immutableOnly.status).toBe('REQUIRES_DB_RESET');
    expect(immutableOnly.requiresEphemeralDbReset).toBe(true);
  });

  it('builds complete Scenario B-E API requests and formats BLOCKED/HTTP/PG telemetry reports', async () => {
    const scenarios = await import('@/load-tests/lib/scenarios');
    const telemetry = await import('@/load-tests/lib/telemetry');

    const cbtReqs = scenarios.buildStudentCbtFlowRequests({
      targetOrigin: 'http://127.0.0.1:3100',
      paperId: 'd5000001-0000-4000-a000-000000000001',
      examSlug: 'aissee',
      targetClass: 6,
      username: 'load_s_p52_0001',
      pin: '482915',
    });
    expect(cbtReqs.makeResumeAttempt('att-1').url).toBe('http://127.0.0.1:3100/api/attempts');
    expect(cbtReqs.makeResumeAttempt('att-1').body).toEqual({
      paperId: 'd5000001-0000-4000-a000-000000000001',
      intent: 'resume',
      expectedAttemptId: 'att-1',
    });
    expect(cbtReqs.makeResultReview('att-1').url).toBe(
      'http://127.0.0.1:3100/api/student/results/att-1'
    );

    const pReqs = scenarios.buildPracticeLifecycleRequests({
      targetOrigin: 'http://127.0.0.1:3100',
      examSlug: 'aissee',
      subjectId: 'd5000001-0000-4000-b000-000000000001',
      targetClass: 6,
      questionCount: 5,
    });
    expect(pReqs.makeGetSession('sess-1').url).toBe(
      'http://127.0.0.1:3100/api/student/practice-sessions/sess-1'
    );
    expect(pReqs.unifiedAnalytics.url).toBe(
      'http://127.0.0.1:3100/api/student/analytics/unified?targetClass=6'
    );

    const blockedReport = telemetry.evaluateSloCompliance({
      profileId: 'mvp_acceptance_500',
      targetEnv: 'staging',
      executed: false,
      blockedReason: 'Staging target unapproved (OD-TEST-02)',
      openDecisionBlockers: ['OD-ARCH-01', 'OD-TEST-01', 'OD-TEST-02'],
      dashboardApiLatenciesMs: [],
      firstQuestionLatenciesMs: [],
      inTestNavigationLatenciesMs: [],
      compressedQuestionPayloadBytes: null,
      acknowledgedResponseLoss: 0,
      duplicateEvaluations: 0,
      httpStatusCounts: { status2xx: 0, status401: 0, status403: 0, status409: 0, status422: 0, status429: 0, status5xx: 0, statusOther: 0 },
      requestsPerSecond: 0,
      timeoutCount: 0,
      authFailureCount: 0,
      syncRetriesTotal: 0,
    });
    expect(blockedReport.overallStatus).toBe('BLOCKED');

    const cancelledReport = telemetry.evaluateSloCompliance({
      profileId: 'smoke',
      targetEnv: 'local',
      executed: false,
      cancelled: true,
      cleanupStatus: 'VERIFIED',
      dashboardApiLatenciesMs: [],
      firstQuestionLatenciesMs: [],
      inTestNavigationLatenciesMs: [],
      compressedQuestionPayloadBytes: null,
      acknowledgedResponseLoss: 0,
      duplicateEvaluations: 0,
    });
    expect(cancelledReport.overallStatus).toBe('CANCELLED');

    const cleanupFailedReport = telemetry.evaluateSloCompliance({
      profileId: 'smoke',
      targetEnv: 'staging',
      executed: true,
      cleanupVerified: false,
      cleanupStatus: 'FAILED',
      dashboardApiLatenciesMs: [50],
      firstQuestionLatenciesMs: [100],
      inTestNavigationLatenciesMs: [40],
      compressedQuestionPayloadBytes: 1024,
      acknowledgedResponseLoss: 0,
      duplicateEvaluations: 0,
    });
    expect(cleanupFailedReport.overallStatus).toBe('CLEANUP_FAILED');

    const md = telemetry.formatLoadReportMarkdown({
      report: blockedReport,
      gitSha: 'deadbeef',
      runner: 'live-staging-runner',
      runId: 'p52_blk_01',
      operator: 'ci-operator',
      triggerSource: 'manual_dispatch',
      openDecisionBlockers: ['OD-ARCH-01', 'OD-TEST-01', 'OD-TEST-02'],
      pgTelemetrySummary: {
        activeConnections: 4,
        longRunningQueries: 0,
        lockWaits: 0,
        poolNumBackends: 8,
        duplicateActiveAttempts: 0,
        duplicateEvaluations: 0,
        duplicateActivePracticeSessions: 0,
        activeAuthSessions: 3,
        pgStatStatementsStatus: 'UNMEASURED',
        databaseErrors: [],
      },
    });
    expect(md).toContain('BLOCKED');
    expect(md).toContain('p52_blk_01');
    expect(md).toContain('HTTP Status Breakdown');
    expect(md).toContain('PostgreSQL Telemetry Summary');
    expect(md).toContain('pg_stat_statements=`UNMEASURED`');
  });

  it('includes Phase 5.2 scenario steps in k6 script, cleanup/practice probes in SQL, and mandatory lifecycle workflow gates', () => {
    const k6Source = readFileSync(path.join(repoRoot, 'load-tests/k6/cbt-load-test.js'), 'utf8');
    expect(k6Source).toContain('/api/student/mocks/');
    expect(k6Source).toContain("intent: 'resume'");
    expect(k6Source).toContain('marked_for_review');
    expect(k6Source).toContain('/api/student/results/');
    expect(k6Source).toContain('/api/student/practice-sessions/');
    expect(k6Source).toContain('/api/student/analytics/unified');
    expect(k6Source).toContain('pre_submit_no_answer_key_leak');

    const sqlProbes = readFileSync(
      path.join(repoRoot, 'load-tests/sql/pg_telemetry_probes.sql'),
      'utf8'
    );
    expect(sqlProbes).toContain("interval '2 seconds'");
    expect(sqlProbes).toContain('student_practice_sessions');
    expect(sqlProbes).toContain('auth_sessions');

    const workflowYml = readFileSync(
      path.join(repoRoot, '.github/workflows/load-test-manual.yml'),
      'utf8'
    );
    expect(workflowYml).toContain('run_id');
    expect(workflowYml).toContain('run-live-load.mjs');
    expect(workflowYml).toContain('STAGING_LOAD_DB_URL');
    expect(workflowYml).not.toContain('skipping live staging cleanup');
    expect(workflowYml).toContain('if: always()');
    expect(workflowYml).not.toContain('Preflight ready');
    expect(workflowYml).toContain('manual-load-test-${{ inputs.target_env }}');
    expect(workflowYml).toContain('continue-on-error: true');
    expect(workflowYml).toContain('load-tests/reports/pg-telemetry-diagnostics-');

    const adaptersSource = readFileSync(
      path.join(repoRoot, 'load-tests/lib/adapters.ts'),
      'utf8'
    );
    expect(adaptersSource).not.toContain('PG_TELEMETRY_BUNDLE_SQL');
    expect(adaptersSource).not.toContain('compat_noop');
  });
});
