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
