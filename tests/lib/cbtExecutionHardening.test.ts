import { describe, expect, it, vi } from 'vitest';
import {
  executeExpirySubmitFlow,
  executeManualSubmitFlow,
  startAttemptSession,
  syncAttemptSession,
} from '@/lib/cbtAttemptClient';

describe('Phase 3.2.4 CBT client transport & server-time hardening (TDD)', () => {
  it('parses authoritative serverTime from POST /api/attempts', async () => {
    const mockFetch = vi.fn(async () =>
      new Response(
        JSON.stringify({
          attemptId: 'att-324',
          paperId: 'paper-324',
          status: 'IN_PROGRESS',
          startedAt: '2026-12-13T12:00:00.000Z',
          expiresAt: '2026-12-13T14:30:00.000Z',
          serverTime: '2026-12-13T12:00:02.000Z',
          durationMinutes: 150,
          activeSessionToken: 'tok-324',
          responses: { 'q-1': 'A' },
          paletteStatus: { 'q-1': 'answered' },
          lastSyncVersion: 1,
          resumed: true,
          questionOrder: ['q-2', 'q-1'],
          questionOptionOrders: { 'q-1': ['B', 'A', 'D', 'C'] },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );

    const outcome = await startAttemptSession('paper-324', mockFetch as unknown as typeof fetch);
    expect(outcome.kind).toBe('active');
    if (outcome.kind === 'active') {
      expect(outcome.session.serverTime).toBe('2026-12-13T12:00:02.000Z');
      expect(outcome.session.questionOrder).toEqual(['q-2', 'q-1']);
      expect(outcome.session.questionOptionOrders).toEqual({ 'q-1': ['B', 'A', 'D', 'C'] });
    }
  });

  it('distinguishes 401 unauthenticated and 409 conflict on sync and submit flows', async () => {
    const fetch401 = vi.fn(async () =>
      new Response(JSON.stringify({ error: 'Session expired' }), { status: 401 })
    );
    const sync401 = await syncAttemptSession(
      {
        attemptId: 'att-1',
        sessionToken: 'tok-1',
        expectedSyncVersion: 0,
        responses: {},
        paletteStatus: {},
      },
      fetch401 as unknown as typeof fetch
    );
    expect(sync401.kind).toBe('unauthenticated');

    const submit401 = await executeExpirySubmitFlow({
      attemptId: 'att-1',
      sessionToken: 'tok-1',
      idempotencyKey: 'idem-1',
      getLastAcknowledgedSnapshot: () => ({ responses: { q1: 'A' }, paletteStatus: { q1: 'answered' } }),
      fetchImpl: fetch401 as unknown as typeof fetch,
    });
    expect(submit401.kind).toBe('unauthenticated');

    const fetch409 = vi.fn(async () =>
      new Response(JSON.stringify({ error: 'Already evaluated in another tab' }), { status: 409 })
    );
    const manual409 = await executeManualSubmitFlow({
      attemptId: 'att-1',
      sessionToken: 'tok-1',
      idempotencyKey: 'idem-1',
      expectedSyncVersion: 0,
      pendingResponses: {},
      pendingPaletteStatus: {},
      lastAcknowledgedSnapshot: { responses: {}, paletteStatus: {} },
      hasPendingChanges: false,
      fetchImpl: fetch409 as unknown as typeof fetch,
    });
    expect(manual409.kind).toBe('conflict');
  });

  it('reuses identical Idempotency-Key across retry attempts and stores attempt-scoped recovery keys', async () => {
    const {
      getAttemptStorageKey,
      getOrPersistAttemptIdempotencyKey,
      clearPersistedAttemptIdempotencyKey,
    } = await import('@/lib/cbtAttemptClient');

    expect(getAttemptStorageKey('paper-1', 'att-a')).not.toBe(
      getAttemptStorageKey('paper-1', 'att-b')
    );

    const store = new Map<string, string>();
    const fakeStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
      removeItem: (k: string) => {
        store.delete(k);
      },
    };

    const k1 = getOrPersistAttemptIdempotencyKey('att-a', () => 'idem-uuid-1', fakeStorage);
    const k2 = getOrPersistAttemptIdempotencyKey('att-a', () => 'idem-uuid-2', fakeStorage);
    expect(k1).toBe('idem-uuid-1');
    expect(k2).toBe('idem-uuid-1');

    clearPersistedAttemptIdempotencyKey('att-a', fakeStorage);
    const k3 = getOrPersistAttemptIdempotencyKey('att-a', () => 'idem-uuid-3', fakeStorage);
    expect(k3).toBe('idem-uuid-3');
  });

  it('orders questions strictly per server snapshot, anchors timer to server clock offset, and isolates local recovery buffers per attemptId', async () => {
    const {
      resolveOrderedQuestionIds,
      computeServerClockOffsetMs,
      computeRemainingSecondsFromServerAnchor,
      mergeAttemptRecoveryState,
    } = await import('@/lib/cbtExecutionHelpers');

    // 1. Frozen server questionOrder preserves every question without dropping/duplicating
    expect(
      resolveOrderedQuestionIds(['q-1', 'q-2', 'q-3', 'q-4'], ['q-3', 'q-1', 'q-3'])
    ).toEqual(['q-3', 'q-1', 'q-2', 'q-4']);

    // 2. Server-anchored timer compensates for skewed device clock (device 10m ahead of server)
    const serverTimeIso = '2026-12-13T12:00:00.000Z';
    const skewedClientNowMs = Date.parse('2026-12-13T12:10:00.000Z');
    const expiresAtMs = Date.parse('2026-12-13T14:30:00.000Z');
    const offsetMs = computeServerClockOffsetMs(serverTimeIso, skewedClientNowMs, 0);
    expect(offsetMs).toBe(-600_000);
    expect(
      computeRemainingSecondsFromServerAnchor(expiresAtMs, offsetMs, skewedClientNowMs)
    ).toBe(150 * 60);

    // 3. Recovery buffer isolation: old submitted att-1 never bleeds into active att-2; active att-2 merges unsynced local edits
    const store = new Map<string, string>();
    const fakeStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
      removeItem: (k: string) => {
        store.delete(k);
      },
    };
    store.set(
      'cbt_attempt_paper-1::att-1',
      JSON.stringify({
        paperId: 'paper-1',
        attemptId: 'att-1',
        currentQuestionIndex: 2,
        responses: { 'q-1': 'D' },
        paletteStatus: { 'q-1': 'answered' },
        secondsRemaining: 0,
        isSubmitted: true,
        savedAt: 1000,
      })
    );

    const freshAtt2 = mergeAttemptRecoveryState({
      paperId: 'paper-1',
      attemptId: 'att-2',
      orderedQuestionIds: ['q-3', 'q-1', 'q-2'],
      serverResponses: {},
      serverPaletteStatus: {},
      storage: fakeStorage,
    });
    expect(freshAtt2.recoveredLocalEdits).toBe(false);
    expect(freshAtt2.responses).toEqual({});
    expect(freshAtt2.paletteStatus['q-3']).toBe('unanswered');
    expect(freshAtt2.paletteStatus['q-1']).toBe('not_visited');

    store.set(
      'cbt_attempt_paper-1::att-2',
      JSON.stringify({
        paperId: 'paper-1',
        attemptId: 'att-2',
        currentQuestionIndex: 1,
        responses: { 'q-1': 'C' },
        paletteStatus: { 'q-1': 'answered', 'q-3': 'unanswered' },
        secondsRemaining: 8500,
        isSubmitted: false,
        savedAt: 2000,
      })
    );

    const resumedAtt2 = mergeAttemptRecoveryState({
      paperId: 'paper-1',
      attemptId: 'att-2',
      orderedQuestionIds: ['q-3', 'q-1', 'q-2'],
      serverResponses: { 'q-3': 'A' },
      serverPaletteStatus: { 'q-3': 'answered' },
      storage: fakeStorage,
    });
    expect(resumedAtt2.recoveredLocalEdits).toBe(true);
    expect(resumedAtt2.responses).toEqual({ 'q-3': 'A', 'q-1': 'C' });
    expect(resumedAtt2.currentQuestionIndex).toBe(1);
  });

  it('clamps synced expiresAt so reconnect clock correction recalculates remaining time without extending the deadline', async () => {
    const {
      clampSyncedExpiresAtMs,
      computeRemainingSecondsFromServerAnchor,
      computeServerClockOffsetMs,
    } = await import('@/lib/cbtExecutionHelpers');

    const initialExpiresIso = '2026-12-13T12:30:00.000Z';
    const initialExpiresMs = Date.parse(initialExpiresIso);
    expect(clampSyncedExpiresAtMs(null, initialExpiresIso)).toBe(initialExpiresMs);

    // Server cannot extend deadline beyond already anchored expiresAtMs on client reconnect
    expect(clampSyncedExpiresAtMs(initialExpiresMs, '2026-12-13T12:35:00.000Z')).toBe(
      initialExpiresMs
    );
    // Earlier authoritative closure is respected
    expect(clampSyncedExpiresAtMs(initialExpiresMs, '2026-12-13T12:28:00.000Z')).toBe(
      Date.parse('2026-12-13T12:28:00.000Z')
    );

    // Client clock drifted +45s faster while offline; reconnect sync recalculates true remaining time
    const serverTimeAtReconnect = '2026-12-13T12:20:00.000Z';
    const skewedClientNowMs = Date.parse('2026-12-13T12:20:45.000Z');
    const recalculatedOffsetMs = computeServerClockOffsetMs(
      serverTimeAtReconnect,
      skewedClientNowMs,
      0
    );
    const clampedExpiresMs = clampSyncedExpiresAtMs(initialExpiresMs, '2026-12-13T12:31:00.000Z');
    const remaining = computeRemainingSecondsFromServerAnchor(
      clampedExpiresMs,
      recalculatedOffsetMs,
      skewedClientNowMs
    );

    expect(clampedExpiresMs).toBe(initialExpiresMs);
    expect(remaining).toBe(600);
  });

  it('submits only server-acknowledged answers on offline expiry and preserves unsynced diff for reconciliation', async () => {
    const {
      extractUnsyncedResponseDiff,
      persistReconciliationRecord,
      readReconciliationRecord,
      clearReconciliationRecord,
    } = await import('@/lib/cbtExecutionHelpers');

    const acknowledged = { 'q-1': 'A', 'q-3': 'D' } as const;
    const localOfflineEdits = { 'q-1': 'C', 'q-2': 'B', 'q-3': 'D' } as const;

    const diff = extractUnsyncedResponseDiff(localOfflineEdits, acknowledged);
    expect(diff).toEqual({
      'q-1': { localSelected: 'C', syncedSelected: 'A' },
      'q-2': { localSelected: 'B', syncedSelected: null },
    });

    const store = new Map<string, string>();
    const fakeStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
      removeItem: (k: string) => {
        store.delete(k);
      },
    };

    persistReconciliationRecord('att-offline-1', diff, fakeStorage);
    const saved = readReconciliationRecord('att-offline-1', fakeStorage);
    expect(saved?.attemptId).toBe('att-offline-1');
    expect(saved?.unsyncedDiff).toEqual(diff);

    const submittedPayloads: Array<Record<string, unknown>> = [];
    const mockFetch = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      submittedPayloads.push(JSON.parse(String(init?.body ?? '{}')));
      return new Response(
        JSON.stringify({
          attemptId: 'att-offline-1',
          paperId: 'paper-1',
          score: 3,
          maxScore: 9,
          correctCount: 1,
          incorrectCount: 0,
          unansweredCount: 2,
          percentage: 33.33,
          timeTakenSeconds: 1800,
          answerKey: [],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    });

    const outcome = await executeExpirySubmitFlow({
      attemptId: 'att-offline-1',
      sessionToken: 'tok-offline',
      idempotencyKey: 'idem-offline-1',
      getLastAcknowledgedSnapshot: () => ({
        responses: { ...acknowledged },
        paletteStatus: { 'q-1': 'answered', 'q-3': 'answered' },
      }),
      fetchImpl: mockFetch as unknown as typeof fetch,
    });

    expect(outcome.kind).toBe('evaluated');
    expect(submittedPayloads[0]?.responses).toEqual({ 'q-1': 'A', 'q-3': 'D' });
    // Unsynced local diff remains preserved for reconciliation until explicitly cleared
    expect(readReconciliationRecord('att-offline-1', fakeStorage)?.unsyncedDiff).toEqual(diff);
    clearReconciliationRecord('att-offline-1', fakeStorage);
    expect(readReconciliationRecord('att-offline-1', fakeStorage)).toBeNull();
  });

  it('retrieves existing evaluation when retrying with same Idempotency-Key after a network timeout', async () => {
    const { submitAttemptSession } = await import('@/lib/cbtAttemptClient');
    const seenKeys: string[] = [];
    let callCount = 0;

    const flakyFetch = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      callCount++;
      const headers = new Headers(init?.headers);
      seenKeys.push(headers.get('Idempotency-Key') ?? '');
      if (callCount === 1) {
        throw new Error('Request timed out after server already persisted evaluation');
      }
      return new Response(
        JSON.stringify({
          attemptId: 'att-timeout-1',
          paperId: 'paper-1',
          score: 6,
          maxScore: 9,
          correctCount: 2,
          incorrectCount: 0,
          unansweredCount: 1,
          percentage: 66.67,
          timeTakenSeconds: 420,
          answerKey: [],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    });

    await expect(
      submitAttemptSession(
        {
          attemptId: 'att-timeout-1',
          sessionToken: 'tok-timeout',
          idempotencyKey: 'idem-retry-123',
          responses: { 'q-1': 'A', 'q-2': 'B' },
          paletteStatus: { 'q-1': 'answered', 'q-2': 'answered' },
        },
        flakyFetch as unknown as typeof fetch
      )
    ).rejects.toThrow(/timed out/i);

    const retryOutcome = await submitAttemptSession(
      {
        attemptId: 'att-timeout-1',
        sessionToken: 'tok-timeout',
        idempotencyKey: 'idem-retry-123',
        responses: { 'q-1': 'A', 'q-2': 'B' },
        paletteStatus: { 'q-1': 'answered', 'q-2': 'answered' },
      },
      flakyFetch as unknown as typeof fetch
    );

    expect(seenKeys).toEqual(['idem-retry-123', 'idem-retry-123']);
    expect(retryOutcome.kind).toBe('evaluated');
    if (retryOutcome.kind === 'evaluated') {
      expect(retryOutcome.review.attemptId).toBe('att-timeout-1');
      expect(retryOutcome.review.score).toBe(6);
    }
  });
});
