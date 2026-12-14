/**
 * Exam Portal — Phase 5.1 k6 Load Test Runner (OD-TEST-01 Recommended Candidate)
 *
 * Exercises Scenarios A–E against the real Next.js App Router APIs:
 *   A. Dashboard & published paper discovery (`POST /api/auth/student/login`, `GET /api/student/dashboard`, `GET /api/student/mocks`)
 *   B. Simultaneous / staggered attempt starts (`POST /api/attempts`)
 *   C. Changed-only 10–15s response sync waves (`PATCH /api/attempts/:attemptId/sync`)
 *   D. Submission & expiry burst with Idempotency-Key (`POST /api/attempts/:attemptId/submit`)
 *   E. Isolated practice-session lifecycle (`POST/PATCH/POST /api/student/practice-sessions*`)
 *
 * SAFETY: Strictly refuses production targets or missing explicit non-production opt-in.
 * Never embed privileged DB credentials or log PINs / session cookies.
 */
import http from 'k6/http';
import { check, group, sleep } from 'k6';
import { Counter, Trend } from 'k6/metrics';

const PROFILE = (__ENV.LOAD_PROFILE || 'smoke').trim();
const TARGET_ENV = (__ENV.LOAD_TARGET_ENV || 'local').trim().toLowerCase();
const RAW_TARGET_URL = (__ENV.LOAD_TARGET_URL || 'http://127.0.0.1:3100').trim().replace(/\/+$/, '');
const ALLOW_STAGING = (__ENV.ALLOW_STAGING_LOAD_TEST || 'false').trim().toLowerCase() === 'true';
const PAPER_ID = (__ENV.LOAD_PAPER_ID || 'd5100000-0000-4000-a000-000000000101').trim();
const SUBJECT_ID = (__ENV.LOAD_SUBJECT_ID || 'd5100000-0000-4000-b000-000000000006').trim();
const SYNTHETIC_PIN = (__ENV.LOAD_SYNTHETIC_PIN || '482915').trim();
const RUN_PREFIX = (__ENV.LOAD_RUN_PREFIX || 'sim').trim();
const SYNC_CADENCE_SEC = Math.max(1, Number(__ENV.LOAD_SYNC_CADENCE_SECONDS || 12));

function assertSafeTarget() {
  if (TARGET_ENV === 'production' || TARGET_ENV === 'prod') {
    throw new Error('Refusing load test run against production target environment.');
  }
  if (/prod|production|exam-portal\.vercel\.app/i.test(RAW_TARGET_URL)) {
    throw new Error(`Refusing load test against protected target URL: ${RAW_TARGET_URL}`);
  }
  if (TARGET_ENV === 'staging' && !ALLOW_STAGING) {
    throw new Error('Staging target requires ALLOW_STAGING_LOAD_TEST=true.');
  }
  if (PROFILE !== 'smoke' && PROFILE !== 'baseline_100' && PROFILE !== 'mvp_acceptance_500') {
    throw new Error(`Unsupported Phase 5.1 profile "${PROFILE}". Allowed: smoke, baseline_100, mvp_acceptance_500.`);
  }
}

assertSafeTarget();

const PROFILE_CONFIGS = {
  smoke: { vus: 10, startStage: '5s', syncStage: '15s', burstStage: '5s' },
  baseline_100: { vus: 100, startStage: '30s', syncStage: '90s', burstStage: '20s' },
  mvp_acceptance_500: { vus: 500, startStage: '60s', syncStage: '180s', burstStage: '30s' },
};

const activeProfile = PROFILE_CONFIGS[PROFILE];

const dashboardLatencyMs = new Trend('dashboard_latency_ms', true);
const firstQuestionMs = new Trend('first_question_ms', true);
const attemptSyncMs = new Trend('attempt_sync_ms', true);
const attemptSubmitMs = new Trend('attempt_submit_ms', true);
const practiceLifecycleMs = new Trend('practice_lifecycle_ms', true);

const acknowledgedResponseLoss = new Counter('acknowledged_response_loss');
const duplicateEvaluations = new Counter('duplicate_evaluations');

export const options = {
  scenarios: {
    cbt_exam_cohort: {
      executor: 'ramping-vus',
      startVUs: 0,
      stages: [
        { duration: activeProfile.startStage, target: activeProfile.vus },
        { duration: activeProfile.syncStage, target: activeProfile.vus },
        { duration: activeProfile.burstStage, target: 0 },
      ],
      gracefulRampDown: '10s',
      exec: 'runCbtExamJourney',
    },
    practice_isolated_cohort: {
      executor: 'constant-vus',
      vus: Math.max(2, Math.floor(activeProfile.vus * 0.1)),
      duration: activeProfile.syncStage,
      exec: 'runPracticeJourney',
    },
  },
  thresholds: {
    dashboard_latency_ms: ['p(95)<500'],
    first_question_ms: ['p(95)<2000'],
    acknowledged_response_loss: ['count==0'],
    duplicate_evaluations: ['count==0'],
  },
};

function sameOriginHeaders(extra) {
  return Object.assign(
    {
      'Content-Type': 'application/json',
      Origin: RAW_TARGET_URL,
      Referer: `${RAW_TARGET_URL}/`,
      'Sec-Fetch-Site': 'same-origin',
    },
    extra || {}
  );
}

function loginSyntheticStudent(vuIndex) {
  const padded = String(((vuIndex - 1) % activeProfile.vus) + 1).padStart(4, '0');
  const username = `load_s_${RUN_PREFIX}_${padded}`;
  const octet3 = Math.floor((vuIndex - 1) / 250) + 1;
  const octet4 = ((vuIndex - 1) % 250) + 1;
  const res = http.post(
    `${RAW_TARGET_URL}/api/auth/student/login`,
    JSON.stringify({ username, pin: SYNTHETIC_PIN, deviceLabel: `k6-${PROFILE}` }),
    { headers: sameOriginHeaders({ 'X-Forwarded-For': `198.51.${octet3}.${octet4}` }) }
  );
  check(res, { 'student login 200': (r) => r.status === 200 });
  return res.status === 200;
}

export function runCbtExamJourney() {
  const jar = http.cookieJar();
  jar.clear(RAW_TARGET_URL);

  if (!loginSyntheticStudent(__VU)) {
    sleep(1);
    return;
  }

  group('Scenario A — Dashboard and Mock Catalog Discovery', () => {
    const dashRes = http.get(`${RAW_TARGET_URL}/api/student/dashboard`, {
      headers: { Accept: 'application/json' },
    });
    dashboardLatencyMs.add(dashRes.timings.duration);
    check(dashRes, { 'dashboard 200': (r) => r.status === 200 });

    const mocksRes = http.get(`${RAW_TARGET_URL}/api/student/mocks?targetClass=6`, {
      headers: { Accept: 'application/json' },
    });
    dashboardLatencyMs.add(mocksRes.timings.duration);
    check(mocksRes, { 'mocks 200': (r) => r.status === 200 });
  });

  let attemptId = null;
  let sessionToken = null;
  let syncVersion = 0;

  group('Scenario B — Attempt Start / Resume', () => {
    const startRes = http.post(
      `${RAW_TARGET_URL}/api/attempts`,
      JSON.stringify({ paperId: PAPER_ID, intent: 'start' }),
      { headers: sameOriginHeaders() }
    );
    firstQuestionMs.add(startRes.timings.duration);
    const ok = check(startRes, { 'attempt started 200/201': (r) => r.status === 200 || r.status === 201 });
    if (ok) {
      const body = startRes.json();
      attemptId = body.attemptId;
      sessionToken = body.activeSessionToken;
      syncVersion = Number(body.lastSyncVersion || 0);
    }
  });

  if (!attemptId || !sessionToken) {
    sleep(1);
    return;
  }

  const responses = {};
  const paletteStatus = {};

  group('Scenario C — Changed-Only 10-15s Sync Cadence', () => {
    for (let wave = 1; wave <= 3; wave++) {
      const qKey = `d5100000-0000-4000-9000-${String(wave).padStart(12, '0')}`;
      responses[qKey] = ['A', 'B', 'C', 'D'][(__VU + wave) % 4];
      paletteStatus[qKey] = 'answered';

      const syncRes = http.patch(
        `${RAW_TARGET_URL}/api/attempts/${encodeURIComponent(attemptId)}/sync`,
        JSON.stringify({
          sessionToken,
          expectedSyncVersion: syncVersion,
          responses,
          paletteStatus,
        }),
        { headers: sameOriginHeaders() }
      );
      attemptSyncMs.add(syncRes.timings.duration);

      if (syncRes.status === 200) {
        const ack = syncRes.json();
        syncVersion = Number(ack.lastSyncVersion || syncVersion + 1);
      } else if (syncRes.status !== 409 && syncRes.status !== 422) {
        acknowledgedResponseLoss.add(1);
      }
      sleep(SYNC_CADENCE_SEC);
    }
  });

  group('Scenario D — Idempotent Submission Burst', () => {
    const idempotencyKey = `k6-submit-${attemptId}-${__VU}`;
    const submitBody = JSON.stringify({
      idempotencyKey,
      sessionToken,
      responses,
      paletteStatus,
    });
    const headers = sameOriginHeaders({ 'Idempotency-Key': idempotencyKey });
    const s1 = http.post(
      `${RAW_TARGET_URL}/api/attempts/${encodeURIComponent(attemptId)}/submit`,
      submitBody,
      { headers }
    );
    attemptSubmitMs.add(s1.timings.duration);
    check(s1, { 'submit succeeded 200': (r) => r.status === 200 });

    const s2 = http.post(
      `${RAW_TARGET_URL}/api/attempts/${encodeURIComponent(attemptId)}/submit`,
      submitBody,
      { headers }
    );
    attemptSubmitMs.add(s2.timings.duration);
    if (s1.status === 200 && s2.status === 200) {
      const r1 = s1.json();
      const r2 = s2.json();
      if (r1.attemptId !== r2.attemptId || r1.score !== r2.score || r1.correctCount !== r2.correctCount) {
        duplicateEvaluations.add(1);
      }
    }
  });
}

export function runPracticeJourney() {
  const jar = http.cookieJar();
  jar.clear(RAW_TARGET_URL);

  if (!loginSyntheticStudent(__VU + 500)) {
    sleep(1);
    return;
  }

  group('Scenario E — Isolated Practice Session Lifecycle', () => {
    const startRes = http.post(
      `${RAW_TARGET_URL}/api/student/practice-sessions`,
      JSON.stringify({
        examSlug: 'aissee',
        subjectId: SUBJECT_ID,
        targetClass: 6,
        questionCount: 5,
        intent: 'start',
      }),
      { headers: sameOriginHeaders() }
    );
    practiceLifecycleMs.add(startRes.timings.duration);
    if (startRes.status !== 200 && startRes.status !== 201) {
      sleep(1);
      return;
    }
    const session = startRes.json();
    const qId = 'd5100000-0000-4000-9000-000000000001';

    const syncRes = http.patch(
      `${RAW_TARGET_URL}/api/student/practice-sessions/${encodeURIComponent(session.sessionId)}/sync`,
      JSON.stringify({
        sessionToken: session.activeSessionToken,
        expectedSyncVersion: Number(session.lastSyncVersion || 0),
        responses: { [qId]: 'A' },
      }),
      { headers: sameOriginHeaders() }
    );
    practiceLifecycleMs.add(syncRes.timings.duration);

    const submitRes = http.post(
      `${RAW_TARGET_URL}/api/student/practice-sessions/${encodeURIComponent(session.sessionId)}/submit`,
      JSON.stringify({
        idempotencyKey: `k6-practice-${session.sessionId}-${__VU}`,
        sessionToken: session.activeSessionToken,
        responses: { [qId]: 'A' },
      }),
      { headers: sameOriginHeaders({ 'Idempotency-Key': `k6-practice-${session.sessionId}-${__VU}` }) }
    );
    practiceLifecycleMs.add(submitRes.timings.duration);
    check(submitRes, { 'practice submit 200': (r) => r.status === 200 });
  });

  sleep(2);
}

export function handleSummary(data) {
  return {
    'load-test-summary.json': JSON.stringify(
      {
        profile: PROFILE,
        targetEnv: TARGET_ENV,
        targetOrigin: RAW_TARGET_URL,
        metrics: {
          dashboard_latency_ms: data.metrics.dashboard_latency_ms || null,
          first_question_ms: data.metrics.first_question_ms || null,
          attempt_sync_ms: data.metrics.attempt_sync_ms || null,
          attempt_submit_ms: data.metrics.attempt_submit_ms || null,
          practice_lifecycle_ms: data.metrics.practice_lifecycle_ms || null,
          acknowledged_response_loss: data.metrics.acknowledged_response_loss || null,
          duplicate_evaluations: data.metrics.duplicate_evaluations || null,
        },
      },
      null,
      2
    ),
  };
}
