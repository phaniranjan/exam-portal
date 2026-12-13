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
});
