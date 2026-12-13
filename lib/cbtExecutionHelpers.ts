import {
  getAttemptStorageKey,
  type StorageLike,
} from '@/lib/cbtAttemptClient';

export type CBTPaletteStatus =
  | 'not_visited'
  | 'unanswered'
  | 'answered'
  | 'marked_for_review';
export type CBTOptionChoice = 'A' | 'B' | 'C' | 'D';

export interface CBTAttemptRecoveryPayload {
  paperId: string;
  attemptId?: string | null;
  currentQuestionIndex: number;
  responses: Record<string, CBTOptionChoice>;
  paletteStatus: Record<string, CBTPaletteStatus>;
  secondsRemaining: number;
  isSubmitted: boolean;
  savedAt: number;
}

/**
 * Orders question IDs strictly according to a frozen server-side `questionOrder`
 * without dropping or duplicating questions.
 */
export function resolveOrderedQuestionIds(
  availableQuestionIds: readonly string[],
  serverOrder?: readonly string[] | null
): string[] {
  if (!serverOrder || serverOrder.length === 0) {
    return [...availableQuestionIds];
  }

  const availableSet = new Set(availableQuestionIds);
  const ordered: string[] = [];
  const seen = new Set<string>();

  for (const qId of serverOrder) {
    if (availableSet.has(qId) && !seen.has(qId)) {
      seen.add(qId);
      ordered.push(qId);
    }
  }

  for (const qId of availableQuestionIds) {
    if (!seen.has(qId)) {
      seen.add(qId);
      ordered.push(qId);
    }
  }

  return ordered;
}

export function buildInitialCBTPalette(
  questionIds: readonly string[]
): Record<string, CBTPaletteStatus> {
  const statusMap: Record<string, CBTPaletteStatus> = {};
  questionIds.forEach((id, index) => {
    statusMap[id] = index === 0 ? 'unanswered' : 'not_visited';
  });
  return statusMap;
}

export function sanitizeCBTResponses(
  raw: Record<string, string> | undefined
): Record<string, CBTOptionChoice> {
  const sanitized: Record<string, CBTOptionChoice> = {};
  if (!raw) return sanitized;
  for (const [qId, choice] of Object.entries(raw)) {
    if (choice === 'A' || choice === 'B' || choice === 'C' || choice === 'D') {
      sanitized[qId] = choice;
    }
  }
  return sanitized;
}

export function computeServerClockOffsetMs(
  serverTimeIso?: string | null,
  clientNowMs = Date.now(),
  fallbackOffsetMs = 0
): number {
  if (!serverTimeIso) return fallbackOffsetMs;
  const serverMs = Date.parse(serverTimeIso);
  if (!Number.isFinite(serverMs)) return fallbackOffsetMs;
  return serverMs - clientNowMs;
}

export function computeRemainingSecondsFromServerAnchor(
  expiresAtMs: number,
  serverOffsetMs: number,
  clientNowMs = Date.now()
): number {
  if (!Number.isFinite(expiresAtMs)) return 0;
  const adjustedNowMs = clientNowMs + serverOffsetMs;
  return Math.max(0, Math.floor((expiresAtMs - adjustedNowMs) / 1000));
}

/**
 * Merges server-acknowledged attempt state with an attempt-scoped local recovery
 * buffer ONLY if the stored buffer belongs to the exact same `attemptId` and was
 * not already submitted.
 */
export function mergeAttemptRecoveryState(params: {
  paperId: string;
  attemptId?: string;
  orderedQuestionIds: readonly string[];
  serverResponses?: Record<string, string>;
  serverPaletteStatus?: Record<string, string>;
  storage?: StorageLike | null;
}): {
  responses: Record<string, CBTOptionChoice>;
  paletteStatus: Record<string, CBTPaletteStatus>;
  currentQuestionIndex: number;
  recoveredLocalEdits: boolean;
} {
  const basePalette = buildInitialCBTPalette(params.orderedQuestionIds);
  const serverResponses = sanitizeCBTResponses(params.serverResponses);
  const serverPalette: Record<string, CBTPaletteStatus> = {
    ...basePalette,
    ...((params.serverPaletteStatus ?? {}) as Record<string, CBTPaletteStatus>),
  };

  let localRecovery: CBTAttemptRecoveryPayload | null = null;
  if (params.storage && params.attemptId) {
    try {
      const raw = params.storage.getItem(
        getAttemptStorageKey(params.paperId, params.attemptId)
      );
      if (raw) {
        const parsed = JSON.parse(raw) as CBTAttemptRecoveryPayload;
        if (
          parsed.paperId === params.paperId &&
          parsed.attemptId === params.attemptId &&
          !parsed.isSubmitted
        ) {
          localRecovery = parsed;
        }
      }
    } catch {
      // Ignore malformed recovery buffer cleanly
    }
  }

  const responses = localRecovery
    ? { ...serverResponses, ...sanitizeCBTResponses(localRecovery.responses) }
    : serverResponses;
  const paletteStatus: Record<string, CBTPaletteStatus> = localRecovery
    ? { ...serverPalette, ...(localRecovery.paletteStatus ?? {}) }
    : serverPalette;

  const firstId = params.orderedQuestionIds[0];
  if (firstId && paletteStatus[firstId] === 'not_visited') {
    paletteStatus[firstId] = responses[firstId] ? 'answered' : 'unanswered';
  }

  const currentQuestionIndex =
    localRecovery &&
    localRecovery.currentQuestionIndex >= 0 &&
    localRecovery.currentQuestionIndex < params.orderedQuestionIds.length
      ? localRecovery.currentQuestionIndex
      : 0;

  return {
    responses,
    paletteStatus,
    currentQuestionIndex,
    recoveredLocalEdits: localRecovery !== null,
  };
}

/**
 * Parses an incoming authoritative `expiresAt` timestamp while preventing
 * client-side deadline extension beyond a previously anchored deadline.
 */
export function clampSyncedExpiresAtMs(
  previousExpiresAtMs: number | null | undefined,
  incomingExpiresAtIso: string
): number {
  const parsedIncoming = Date.parse(incomingExpiresAtIso);
  const hasPrevious =
    typeof previousExpiresAtMs === 'number' && Number.isFinite(previousExpiresAtMs);

  if (!Number.isFinite(parsedIncoming)) {
    return hasPrevious ? previousExpiresAtMs : Number.NaN;
  }

  return hasPrevious ? Math.min(previousExpiresAtMs, parsedIncoming) : parsedIncoming;
}

export interface UnsyncedResponseDiffEntry {
  localSelected: CBTOptionChoice | null;
  syncedSelected: CBTOptionChoice | null;
}

export interface AttemptReconciliationRecord {
  attemptId: string;
  recordedAt: string;
  unsyncedDiff: Record<string, UnsyncedResponseDiffEntry>;
}

const RECONCILIATION_STORAGE_PREFIX = 'cbt_reconciliation_';

export function getAttemptReconciliationKey(attemptId: string): string {
  return `${RECONCILIATION_STORAGE_PREFIX}${attemptId}`;
}

/**
 * Extracts per-question answer differences between local browser state and the
 * last server-acknowledged snapshot so offline changes excluded at expiry can
 * be surfaced and preserved for reconciliation.
 */
export function extractUnsyncedResponseDiff(
  localResponses: Record<string, string>,
  acknowledgedResponses: Record<string, string>
): Record<string, UnsyncedResponseDiffEntry> {
  const sanitizedLocal = sanitizeCBTResponses(localResponses);
  const sanitizedAck = sanitizeCBTResponses(acknowledgedResponses);
  const allQuestionIds = new Set([
    ...Object.keys(sanitizedLocal),
    ...Object.keys(sanitizedAck),
  ]);

  const diff: Record<string, UnsyncedResponseDiffEntry> = {};
  for (const qId of allQuestionIds) {
    const localSelected = sanitizedLocal[qId] ?? null;
    const syncedSelected = sanitizedAck[qId] ?? null;
    if (localSelected !== syncedSelected) {
      diff[qId] = { localSelected, syncedSelected };
    }
  }
  return diff;
}

export function persistReconciliationRecord(
  attemptId: string,
  unsyncedDiff: Record<string, UnsyncedResponseDiffEntry>,
  storage?: StorageLike | null,
  nowIso = new Date().toISOString()
): void {
  if (!storage || !attemptId || Object.keys(unsyncedDiff).length === 0) return;
  try {
    const payload: AttemptReconciliationRecord = {
      attemptId,
      recordedAt: nowIso,
      unsyncedDiff,
    };
    storage.setItem(getAttemptReconciliationKey(attemptId), JSON.stringify(payload));
  } catch {
    // Ignore storage quota / SSR errors cleanly
  }
}

export function readReconciliationRecord(
  attemptId: string,
  storage?: StorageLike | null
): AttemptReconciliationRecord | null {
  if (!storage || !attemptId) return null;
  try {
    const raw = storage.getItem(getAttemptReconciliationKey(attemptId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<AttemptReconciliationRecord>;
    if (
      parsed.attemptId !== attemptId ||
      !parsed.unsyncedDiff ||
      typeof parsed.unsyncedDiff !== 'object'
    ) {
      return null;
    }
    return {
      attemptId,
      recordedAt: typeof parsed.recordedAt === 'string' ? parsed.recordedAt : '',
      unsyncedDiff: parsed.unsyncedDiff,
    };
  } catch {
    return null;
  }
}

export function clearReconciliationRecord(
  attemptId: string,
  storage?: Pick<StorageLike, 'removeItem'> | null
): void {
  if (!storage?.removeItem || !attemptId) return;
  try {
    storage.removeItem(getAttemptReconciliationKey(attemptId));
  } catch {
    // Ignore storage cleanup errors cleanly
  }
}
