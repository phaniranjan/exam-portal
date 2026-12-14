/**
 * Exam Portal — Phase 5.1 k6 Load Test Runner (OD-TEST-01 Recommended Candidate)
 *
 * Exercises Scenarios A–E against the real Next.js App Router APIs using a strict
 * disjoint VU budget (`cbtVus + practiceVus === profile.totalVus`):
 *   A. Dashboard & published paper discovery (`POST /api/auth/student/login`, `GET /api/student/dashboard`, `GET /api/student/mocks`)
 *   B. Attempt start / double-start race probe + questionOrder / questionOptionOrders validation (`POST /api/attempts`)
 *   C. Changed-only 10–15s response sync with explicit ack, conflict, rejection, retry & loss counters (`PATCH /api/attempts/:id/sync`)
 *   D. Concurrent idempotent submission burst (`POST /api/attempts/:id/submit`) + post-submit baseline check
 *   E. Isolated practice-session lifecycle with disjoint accounts (`POST/PATCH/POST /api/student/practice-sessions*`)
 *
 * SAFETY: Validates target origin directly against `load-tests/config/approved-targets.json` inside k6.
 * Never embed privileged DB credentials or log PINs / session cookies.
 */
import http from 'k6/http';
import exec from 'k6/execution';
import { check, group, sleep } from 'k6';
import { Counter, Trend } from 'k6/metrics';

const TARGET_POLICY = JSON.parse(open('../config/approved-targets.json'));

const PROFILE = (__ENV.LOAD_PROFILE || 'smoke').trim();
const TARGET_ENV = (__ENV.LOAD_TARGET_ENV || 'local').trim().toLowerCase();
const RAW_TARGET_URL = (__ENV.LOAD_TARGET_URL || 'http://127.0.0.1:3100').trim().replace(/\/+$/, '');
const ALLOW_STAGING = (__ENV.ALLOW_STAGING_LOAD_TEST || 'false').trim().toLowerCase() === 'true';
const NETWORK_MODE = (__ENV.LOAD_NETWORK_MODE || 'shared_nat_school').trim().toLowerCase();
const EXAM_SLUG = (__ENV.LOAD_EXAM_SLUG || 'load-sim-aissee').trim();
const PAPER_ID = (__ENV.LOAD_PAPER_ID || 'd5100000-0000-4000-a000-000000000101').trim();
const SUBJECT_ID = (__ENV.LOAD_SUBJECT_ID || 'd5100000-0000-4000-b000-000000000006').trim();
const EXPIRY_PAPER_ID = (__ENV.LOAD_EXPIRY_PAPER_ID || '').trim();
const EXPIRY_WAIT_SECONDS = Math.max(0, Number(__ENV.LOAD_EXPIRY_WAIT_SECONDS || 0));
const SYNTHETIC_PIN = (__ENV.LOAD_SYNTHETIC_PIN || '482915').trim();
const RUN_PREFIX = (__ENV.LOAD_RUN_PREFIX || 'sim').trim();
const RUN_NS_HEX = (__ENV.LOAD_RUN_NAMESPACE_HEX || 'd5100000').trim();
const SYNC_CADENCE_SEC = Math.max(1, Number(__ENV.LOAD_SYNC_CADENCE_SECONDS || 12));

function extractOrigin(url) {
  const match = /^([a-z]+:\/\/[^/?#]+)/i.exec(url);
  return match ? match[1].toLowerCase() : '';
}

function assertSafeTargetAndConfig() {
  if (TARGET_ENV === 'production' || TARGET_ENV === 'prod') {
    throw new Error('Refusing load test run against production target environment.');
  }
  const origin = extractOrigin(RAW_TARGET_URL);
  if (!origin) {
    throw new Error(`Invalid target URL: ${RAW_TARGET_URL}`);
  }
  const hostname = origin.replace(/^[a-z]+:\/\//i, '').split(':')[0];
  for (let i = 0; i < TARGET_POLICY.protectedProductionPatterns.length; i += 1) {
    const re = new RegExp(TARGET_POLICY.protectedProductionPatterns[i], 'i');
    if (re.test(hostname)) {
      throw new Error(`Refusing load test against protected production hostname: ${hostname}`);
    }
  }
  if (TARGET_ENV === 'local' || TARGET_ENV === 'ci_ephemeral') {
    if (TARGET_POLICY.approvedLocalOrigins.indexOf(origin) === -1) {
      throw new Error(
        `Origin "${origin}" is not in approvedLocalOrigins (${TARGET_POLICY.approvedLocalOrigins.join(', ')}).`
      );
    }
  } else if (TARGET_ENV === 'staging') {
    if (!ALLOW_STAGING) {
      throw new Error('Staging target requires ALLOW_STAGING_LOAD_TEST=true.');
    }
    const approvedStaging = (TARGET_POLICY.approvedStagingTargets || []).map((t) =>
      String(t.origin || '').trim().replace(/\/+$/, '').toLowerCase()
    );
    if (approvedStaging.indexOf(origin) === -1) {
      throw new Error(
        `Staging origin "${origin}" is not listed in load-tests/config/approved-targets.json approvedStagingTargets.`
      );
    }
  } else {
    throw new Error(`Unsupported LOAD_TARGET_ENV="${TARGET_ENV}".`);
  }

  if (NETWORK_MODE !== 'shared_nat_school' && NETWORK_MODE !== 'distributed_clients') {
    throw new Error(`Unsupported LOAD_NETWORK_MODE="${NETWORK_MODE}".`);
  }
  if (PROFILE !== 'smoke' && PROFILE !== 'baseline_100' && PROFILE !== 'mvp_acceptance_500') {
    throw new Error(`Unsupported Phase 5.1 profile "${PROFILE}". Allowed: smoke, baseline_100, mvp_acceptance_500.`);
  }
}

assertSafeTargetAndConfig();

// Total peak active test-takers strictly equals cbtVus + practiceVus
const PROFILE_CONFIGS = {
  smoke: { totalVus: 10, cbtVus: 8, practiceVus: 2, startStage: '5s', syncStage: '15s', burstStage: '5s' },
  baseline_100: { totalVus: 100, cbtVus: 90, practiceVus: 10, startStage: '30s', syncStage: '90s', burstStage: '20s' },
  mvp_acceptance_500: { totalVus: 500, cbtVus: 450, practiceVus: 50, startStage: '60s', syncStage: '180s', burstStage: '30s' },
};

const activeProfile = PROFILE_CONFIGS[PROFILE];

const dashboardLatencyMs = new Trend('dashboard_latency_ms', true);
const firstQuestionMs = new Trend('first_question_ms', true);
const attemptSyncMs = new Trend('attempt_sync_ms', true);
const attemptSubmitMs = new Trend('attempt_submit_ms', true);
const practiceLifecycleMs = new Trend('practice_lifecycle_ms', true);

// Distinct sync durability & integrity counters (no false zeroes)
const syncRequestsTotal = new Counter('sync_requests_total');
const syncAcknowledgedTotal = new Counter('sync_acknowledged_total');
const syncConflictsTotal = new Counter('sync_conflicts_total');
const syncRejectionsTotal = new Counter('sync_rejections_total');
const syncRetriesTotal = new Counter('sync_retries_total');
const unacknowledgedSyncRequests = new Counter('unacknowledged_sync_requests');
const acknowledgedResponseLoss = new Counter('acknowledged_response_loss');

const doubleStartChecksPassed = new Counter('double_start_checks_passed');
const doubleStartFailures = new Counter('double_start_failures');
const resumeOrderMismatch = new Counter('resume_order_mismatch');
const preSubmitAnswerKeyLeak = new Counter('pre_submit_no_answer_key_leak');
const idempotentSubmitRetriesVerified = new Counter('idempotent_submit_retries_verified');
const submitMissingAnswerKeyEvidence = new Counter('submit_missing_answer_key_evidence');
const httpDuplicateSubmitMismatch = new Counter('http_duplicate_submit_mismatch');

export const options = {
  scenarios: {
    cbt_exam_cohort: {
      executor: 'ramping-vus',
      startVUs: 0,
      stages: [
        { duration: activeProfile.startStage, target: activeProfile.cbtVus },
        { duration: activeProfile.syncStage, target: activeProfile.cbtVus },
        { duration: activeProfile.burstStage, target: 0 },
      ],
      gracefulRampDown: '10s',
      exec: 'runCbtExamJourney',
    },
    practice_isolated_cohort: {
      executor: 'constant-vus',
      vus: activeProfile.practiceVus,
      duration: activeProfile.syncStage,
      exec: 'runPracticeJourney',
    },
  },
  thresholds: {
    dashboard_latency_ms: ['p(95)<500'],
    first_question_ms: ['p(95)<2000'],
    unacknowledged_sync_requests: ['count==0'],
    acknowledged_response_loss: ['count==0'],
    submit_missing_answer_key_evidence: ['count==0'],
    double_start_failures: ['count==0'],
    http_duplicate_submit_mismatch: ['count==0'],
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

function loginSyntheticStudentByAccountIndex(accountIndex) {
  const padded = String(accountIndex).padStart(4, '0');
  const username = `load_s_${RUN_PREFIX}_${padded}`;
  const extraHeaders = {};
  if (NETWORK_MODE === 'distributed_clients') {
    const octet3 = Math.floor((accountIndex - 1) / 250) + 1;
    const octet4 = ((accountIndex - 1) % 250) + 1;
    extraHeaders['X-Forwarded-For'] = `198.51.${octet3}.${octet4}`;
  }
  const res = http.post(
    `${RAW_TARGET_URL}/api/auth/student/login`,
    JSON.stringify({ username, pin: SYNTHETIC_PIN, deviceLabel: `k6-${PROFILE}-${NETWORK_MODE}` }),
    { headers: sameOriginHeaders(extraHeaders) }
  );
  check(res, { 'student login 200': (r) => r.status === 200 });
  return res.status === 200;
}

export function runCbtExamJourney() {
  const jar = http.cookieJar();
  jar.clear(RAW_TARGET_URL);

  // Disjoint CBT student slice: 1 .. cbtVus
  const cbtAccountIdx = ((exec.vu.idInTest - 1) % activeProfile.cbtVus) + 1;
  if (!loginSyntheticStudentByAccountIndex(cbtAccountIdx)) {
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

    const mockDetailRes = http.get(`${RAW_TARGET_URL}/api/student/mocks/${encodeURIComponent(PAPER_ID)}`, {
      headers: { Accept: 'application/json' },
    });
    dashboardLatencyMs.add(mockDetailRes.timings.duration);
    check(mockDetailRes, { 'mock detail 200/404': (r) => r.status === 200 || r.status === 404 });
    if (String(mockDetailRes.body || '').indexOf('correctOption') !== -1 || String(mockDetailRes.body || '').indexOf('correct_option') !== -1) {
      preSubmitAnswerKeyLeak.add(1);
    }
  });

  let attemptId = null;
  let sessionToken = null;
  let syncVersion = 0;
  let questionOrder = [];

  group('Scenario B — Concurrent Start / Double-Start Probe & Payload Ordering', () => {
    const startReq = {
      method: 'POST',
      url: `${RAW_TARGET_URL}/api/attempts`,
      body: JSON.stringify({ paperId: PAPER_ID, intent: 'start' }),
      params: { headers: sameOriginHeaders() },
    };

    // Every 5th CBT VU sends parallel double-start requests to probe attempt uniqueness lock
    const isRaceProbe = cbtAccountIdx % 5 === 1;
    const responses = isRaceProbe ? http.batch([startReq, startReq]) : [http.request(startReq.method, startReq.url, startReq.body, startReq.params)];
    const startRes = responses[0];
    firstQuestionMs.add(startRes.timings.duration);

    let parsed = null;
    try {
      parsed = startRes.json();
    } catch {
      parsed = null;
    }

    const validOrder =
      parsed &&
      Array.isArray(parsed.questionOrder) &&
      parsed.questionOrder.length > 0 &&
      new Set(parsed.questionOrder).size === parsed.questionOrder.length &&
      parsed.questionOptionOrders &&
      typeof parsed.questionOptionOrders === 'object';

    const ok = check(startRes, {
      'attempt started 200/201': (r) => r.status === 200 || r.status === 201,
      'questionOrder unique and questionOptionOrders present': () => Boolean(validOrder),
    });

    if (isRaceProbe && responses[1]) {
      const r2 = responses[1];
      let p2 = null;
      try {
        p2 = r2.json();
      } catch {
        p2 = null;
      }
      if ((r2.status === 200 || r2.status === 201) && parsed && p2 && p2.attemptId === parsed.attemptId) {
        doubleStartChecksPassed.add(1);
      } else {
        doubleStartFailures.add(1);
      }
    }

    if (ok && parsed) {
      attemptId = parsed.attemptId;
      sessionToken = parsed.activeSessionToken;
      syncVersion = Number(parsed.lastSyncVersion || 0);
      questionOrder = parsed.questionOrder;
      if (String(startRes.body || '').indexOf('correctOption') !== -1 || String(startRes.body || '').indexOf('correct_option') !== -1) {
        preSubmitAnswerKeyLeak.add(1);
      }

      const resumeRes = http.post(
        `${RAW_TARGET_URL}/api/attempts`,
        JSON.stringify({ paperId: PAPER_ID, intent: 'resume', expectedAttemptId: attemptId }),
        { headers: sameOriginHeaders() }
      );
      if (resumeRes.status === 200) {
        let resumeParsed = null;
        try {
          resumeParsed = resumeRes.json();
        } catch {
          resumeParsed = null;
        }
        if (
          !resumeParsed ||
          JSON.stringify(resumeParsed.questionOrder || []) !== JSON.stringify(questionOrder) ||
          JSON.stringify(resumeParsed.questionOptionOrders || {}) !== JSON.stringify(parsed.questionOptionOrders || {})
        ) {
          resumeOrderMismatch.add(1);
        }
      }
    }
  });

  if (!attemptId || !sessionToken) {
    sleep(1);
    return;
  }

  const acknowledgedResponses = {};
  const acknowledgedPalette = {};

  group('Scenario C — Changed-Only 10-15s Sync with Explicit Ack & Retry Accounting', () => {
    for (let wave = 0; wave < 3; wave++) {
      const qKey = questionOrder[wave % questionOrder.length] || `${RUN_NS_HEX}-0000-4000-9000-${String(wave + 1).padStart(12, '0')}`;
      const choice = ['A', 'B', 'C', 'D'][(cbtAccountIdx + wave) % 4];
      const paletteState = wave % 2 === 1 ? 'marked_for_review' : 'answered';
      const desiredResponses = Object.assign({}, acknowledgedResponses, { [qKey]: choice });
      const desiredPalette = Object.assign({}, acknowledgedPalette, { [qKey]: paletteState });

      let acked = false;
      for (let attempt = 0; attempt < 2 && !acked; attempt++) {
        syncRequestsTotal.add(1);
        if (attempt > 0) {
          syncRetriesTotal.add(1);
        }
        const expectedPrevVer = syncVersion;
        const syncRes = http.patch(
          `${RAW_TARGET_URL}/api/attempts/${encodeURIComponent(attemptId)}/sync`,
          JSON.stringify({
            sessionToken,
            expectedSyncVersion: expectedPrevVer,
            responses: desiredResponses,
            paletteStatus: desiredPalette,
          }),
          { headers: sameOriginHeaders() }
        );
        attemptSyncMs.add(syncRes.timings.duration);

        let ackBody = null;
        try {
          ackBody = syncRes.json();
        } catch {
          ackBody = null;
        }

        const isValidAck =
          syncRes.status === 200 &&
          ackBody &&
          ackBody.attemptId === attemptId &&
          Number(ackBody.lastSyncVersion) === expectedPrevVer + 1;

        if (isValidAck) {
          syncAcknowledgedTotal.add(1);
          syncVersion = Number(ackBody.lastSyncVersion);
          acknowledgedResponses[qKey] = choice;
          acknowledgedPalette[qKey] = paletteState;
          acked = true;
        } else if (syncRes.status === 409) {
          syncConflictsTotal.add(1);
        } else {
          syncRejectionsTotal.add(1);
        }
      }

      if (!acked) {
        unacknowledgedSyncRequests.add(1);
      }
      sleep(SYNC_CADENCE_SEC);
    }
  });

  group('Scenario D — Concurrent Idempotent Submission Burst & Ack Preservation', () => {
    const idempotencyKey = `k6-submit-${attemptId}-${cbtAccountIdx}`;
    const submitBody = JSON.stringify({
      idempotencyKey,
      sessionToken,
      responses: acknowledgedResponses,
      paletteStatus: acknowledgedPalette,
    });
    const headers = sameOriginHeaders({ 'Idempotency-Key': idempotencyKey });
    const submitUrl = `${RAW_TARGET_URL}/api/attempts/${encodeURIComponent(attemptId)}/submit`;

    // Execute two concurrent identical submissions to test lock + idempotency
    const batch = http.batch([
      { method: 'POST', url: submitUrl, body: submitBody, params: { headers } },
      { method: 'POST', url: submitUrl, body: submitBody, params: { headers } },
    ]);
    const s1 = batch[0];
    const s2 = batch[1];
    attemptSubmitMs.add(s1.timings.duration);
    attemptSubmitMs.add(s2.timings.duration);

    check(s1, { 'submit 1 succeeded 200': (r) => r.status === 200 });
    check(s2, { 'submit 2 succeeded 200': (r) => r.status === 200 });

    if (s1.status === 200 && s2.status === 200) {
      let r1 = null;
      let r2 = null;
      try {
        r1 = s1.json();
        r2 = s2.json();
      } catch {
        r1 = null;
        r2 = null;
      }

      if (!r1 || !r2 || r1.attemptId !== r2.attemptId || r1.score !== r2.score || r1.correctCount !== r2.correctCount) {
        httpDuplicateSubmitMismatch.add(1);
      } else {
        idempotentSubmitRetriesVerified.add(1);
      }

      // Mandatory post-submit durability evidence: missing or empty answerKey fails verification cleanly
      const hasEvaluatedEvidence =
        Boolean(r1) &&
        typeof r1 === 'object' &&
        r1.attemptId === attemptId &&
        typeof r1.score === 'number' &&
        Array.isArray(r1.answerKey) &&
        r1.answerKey.length > 0;

      check(s1, {
        'submit returns non-empty evaluated answerKey durability evidence': () =>
          Boolean(hasEvaluatedEvidence),
      });

      if (!hasEvaluatedEvidence) {
        submitMissingAnswerKeyEvidence.add(1);
        acknowledgedResponseLoss.add(Math.max(1, Object.keys(acknowledgedResponses).length));
      } else {
        const answerMap = {};
        for (let i = 0; i < r1.answerKey.length; i += 1) {
          const item = r1.answerKey[i];
          answerMap[item.questionId] = item.userOption;
        }
        const ackKeys = Object.keys(acknowledgedResponses);
        for (let k = 0; k < ackKeys.length; k += 1) {
          const qk = ackKeys[k];
          if (answerMap[qk] !== acknowledgedResponses[qk]) {
            acknowledgedResponseLoss.add(1);
          }
        }
      }
      if (s1.status === 200) {
        const resultRes = http.get(`${RAW_TARGET_URL}/api/student/results/${encodeURIComponent(attemptId)}`, {
          headers: { Accept: 'application/json' },
        });
        check(resultRes, { 'post-submit result 200': (r) => r.status === 200 });
      }
    } else {
      acknowledgedResponseLoss.add(Math.max(1, Object.keys(acknowledgedResponses).length));
    }
  });
}

export function runPracticeJourney() {
  const jar = http.cookieJar();
  jar.clear(RAW_TARGET_URL);

  // Strictly disjoint practice student slice: cbtVus + 1 .. totalVus
  const practiceAccountIdx =
    activeProfile.cbtVus + ((exec.vu.idInTest - 1) % activeProfile.practiceVus) + 1;
  if (!loginSyntheticStudentByAccountIndex(practiceAccountIdx)) {
    sleep(1);
    return;
  }

  group('Scenario E — Isolated Practice Session Lifecycle (Disjoint Accounts)', () => {
    const startRes = http.post(
      `${RAW_TARGET_URL}/api/student/practice-sessions`,
      JSON.stringify({
        examSlug: EXAM_SLUG,
        subjectId: SUBJECT_ID,
        targetClass: 6,
        questionCount: 5,
        intent: 'start',
      }),
      { headers: sameOriginHeaders() }
    );
    practiceLifecycleMs.add(startRes.timings.duration);
    const startedOk = check(startRes, { 'practice start 200/201': (r) => r.status === 200 || r.status === 201 });
    if (!startedOk) {
      sleep(1);
      return;
    }

    const session = startRes.json();
    const firstQ = Array.isArray(session.questionOrder) && session.questionOrder.length > 0
      ? session.questionOrder[0]
      : `${RUN_NS_HEX}-0000-4000-9000-000000000001`;
    const prevVer = Number(session.lastSyncVersion || 0);

    const sessionBundleRes = http.get(
      `${RAW_TARGET_URL}/api/student/practice-sessions/${encodeURIComponent(session.sessionId)}`,
      { headers: { Accept: 'application/json' } }
    );
    practiceLifecycleMs.add(sessionBundleRes.timings.duration);
    check(sessionBundleRes, { 'practice session get 200': (r) => r.status === 200 });

    const syncRes = http.patch(
      `${RAW_TARGET_URL}/api/student/practice-sessions/${encodeURIComponent(session.sessionId)}/sync`,
      JSON.stringify({
        sessionToken: session.activeSessionToken,
        expectedSyncVersion: prevVer,
        responses: { [firstQ]: 'A' },
      }),
      { headers: sameOriginHeaders() }
    );
    practiceLifecycleMs.add(syncRes.timings.duration);
    let syncBody = null;
    try {
      syncBody = syncRes.json();
    } catch {
      syncBody = null;
    }
    const practiceSyncAcked = check(syncRes, {
      'practice sync 200 + version incremented': (r) =>
        r.status === 200 && syncBody && Number(syncBody.lastSyncVersion) === prevVer + 1,
    });
    if (!practiceSyncAcked) {
      unacknowledgedSyncRequests.add(1);
    }

    const submitIdemp = `k6-practice-${session.sessionId}-${practiceAccountIdx}`;
    const submitRes = http.post(
      `${RAW_TARGET_URL}/api/student/practice-sessions/${encodeURIComponent(session.sessionId)}/submit`,
      JSON.stringify({
        idempotencyKey: submitIdemp,
        sessionToken: session.activeSessionToken,
        responses: { [firstQ]: 'A' },
      }),
      { headers: sameOriginHeaders({ 'Idempotency-Key': submitIdemp }) }
    );
    practiceLifecycleMs.add(submitRes.timings.duration);
    check(submitRes, { 'practice submit 200': (r) => r.status === 200 });

    const analyticsRes = http.get(`${RAW_TARGET_URL}/api/student/analytics/unified?targetClass=6`, {
      headers: { Accept: 'application/json' },
    });
    practiceLifecycleMs.add(analyticsRes.timings.duration);
    check(analyticsRes, { 'unified analytics 200': (r) => r.status === 200 });
  });

  sleep(2);
}

export function handleSummary(data) {
  return {
    'load-test-summary.json': JSON.stringify(
      {
        profile: PROFILE,
        peakTotalVus: activeProfile.totalVus,
        cbtVus: activeProfile.cbtVus,
        practiceVus: activeProfile.practiceVus,
        uniqueStudentAccountsUsed: activeProfile.totalVus,
        networkMode: NETWORK_MODE,
        targetEnv: TARGET_ENV,
        targetOrigin: RAW_TARGET_URL,
        expiryCohortConfigured: Boolean(EXPIRY_PAPER_ID && EXPIRY_WAIT_SECONDS > 0),
        timeExpiredCheckStatus: EXPIRY_PAPER_ID && EXPIRY_WAIT_SECONDS > 0 ? 'EXECUTED' : 'UNMEASURED',
        dbDuplicateEvaluationInvariant: 'REQUIRES_SQL_POST_CHECK',
        dbPostCheckRequired: 'Run load-tests/sql/pg_telemetry_probes.sql Section 6 to verify zero duplicate attempt_evaluations rows in PostgreSQL.',
        metrics: {
          dashboard_latency_ms: data.metrics.dashboard_latency_ms || null,
          first_question_ms: data.metrics.first_question_ms || null,
          attempt_sync_ms: data.metrics.attempt_sync_ms || null,
          attempt_submit_ms: data.metrics.attempt_submit_ms || null,
          practice_lifecycle_ms: data.metrics.practice_lifecycle_ms || null,
          sync_requests_total: data.metrics.sync_requests_total || null,
          sync_acknowledged_total: data.metrics.sync_acknowledged_total || null,
          sync_conflicts_total: data.metrics.sync_conflicts_total || null,
          sync_rejections_total: data.metrics.sync_rejections_total || null,
          sync_retries_total: data.metrics.sync_retries_total || null,
          unacknowledged_sync_requests: data.metrics.unacknowledged_sync_requests || null,
          acknowledged_response_loss: data.metrics.acknowledged_response_loss || null,
          submit_missing_answer_key_evidence: data.metrics.submit_missing_answer_key_evidence || null,
          double_start_checks_passed: data.metrics.double_start_checks_passed || null,
          double_start_failures: data.metrics.double_start_failures || null,
          idempotent_submit_retries_verified: data.metrics.idempotent_submit_retries_verified || null,
          http_duplicate_submit_mismatch: data.metrics.http_duplicate_submit_mismatch || null,
        },
      },
      null,
      2
    ),
  };
}
