'use client';

import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { getAttemptStorageKey } from '@/lib/cbtAttemptClient';
import {
  buildInitialCBTPalette,
  clampSyncedExpiresAtMs,
  computeRemainingSecondsFromServerAnchor,
  computeServerClockOffsetMs,
  mergeAttemptRecoveryState,
  type CBTAttemptRecoveryPayload,
  type CBTOptionChoice,
  type CBTPaletteStatus,
} from '@/lib/cbtExecutionHelpers';

export type PaletteStatus = CBTPaletteStatus;
export type OptionChoice = CBTOptionChoice;

interface ServerTimerAnchor {
  expiresAtMs: number;
  serverOffsetMs: number;
}

interface UseCBTOptions {
  paperId: string;
  attemptId?: string | null;
  questionIds: string[];
  durationMinutes: number;
  requireServerTimer?: boolean;
  onAutoSubmit?: () => void;
}

export function useCBT({
  paperId,
  attemptId = null,
  questionIds,
  durationMinutes,
  requireServerTimer = false,
  onAutoSubmit,
}: UseCBTOptions) {
  const totalQuestions = questionIds.length;
  const storageKey = getAttemptStorageKey(paperId, attemptId);

  const initialPalette = useMemo<Record<string, PaletteStatus>>(
    () => buildInitialCBTPalette(questionIds),
    [questionIds]
  );

  const [isHydrated, setIsHydrated] = useState(false);
  const [currentQuestionIndex, setCurrentQuestionIndex] = useState(0);
  const [responses, setResponses] = useState<Record<string, OptionChoice>>({});
  const [paletteStatus, setPaletteStatus] = useState<Record<string, PaletteStatus>>(initialPalette);
  const [secondsRemaining, setSecondsRemaining] = useState<number>(durationMinutes * 60);
  const [isDeadlineElapsed, setIsDeadlineElapsed] = useState<boolean>(false);
  const [isSubmitted, setIsSubmitted] = useState<boolean>(false);

  const autoSubmitCalledRef = useRef(false);
  const serverAnchorRef = useRef<ServerTimerAnchor | null>(null);
  const hasHydratedRef = useRef(false);
  const questionIdsRef = useRef(questionIds);

  useEffect(() => {
    questionIdsRef.current = questionIds;
  }, [questionIds]);

  const computeRemainingFromAnchor = useCallback((): number | null => {
    const anchor = serverAnchorRef.current;
    if (!anchor) return null;
    return computeRemainingSecondsFromServerAnchor(
      anchor.expiresAtMs,
      anchor.serverOffsetMs
    );
  }, []);

  // 1. Mark mounted/hydrated cleanly once; restore local buffer ONLY for unanchored demo fallback
  useEffect(() => {
    if (typeof window === 'undefined' || hasHydratedRef.current) return;
    hasHydratedRef.current = true;

    const timeoutId = setTimeout(() => {
      try {
        if (!requireServerTimer) {
          const raw = localStorage.getItem(storageKey);
          if (raw) {
            const parsed: CBTAttemptRecoveryPayload = JSON.parse(raw);
            if (
              parsed.paperId === paperId &&
              !parsed.isSubmitted
            ) {
              const idx =
                parsed.currentQuestionIndex >= 0 && parsed.currentQuestionIndex < totalQuestions
                  ? parsed.currentQuestionIndex
                  : 0;
              setCurrentQuestionIndex(idx);
              setResponses(parsed.responses || {});

              const mergedStatus: Record<string, PaletteStatus> = {
                ...initialPalette,
                ...(parsed.paletteStatus || {}),
              };
              const currentId = questionIds[idx];
              if (currentId && mergedStatus[currentId] === 'not_visited') {
                mergedStatus[currentId] = 'unanswered';
              }
              setPaletteStatus(mergedStatus);

              if (!serverAnchorRef.current) {
                const elapsedSeconds = Math.max(
                  0,
                  Math.floor((Date.now() - parsed.savedAt) / 1000)
                );
                const updatedRemaining = Math.max(
                  0,
                  (parsed.secondsRemaining ?? durationMinutes * 60) - elapsedSeconds
                );
                setSecondsRemaining(updatedRemaining);
              }
            }
          }
        }
      } catch (err) {
        console.error('[useCBT] Failed to restore progress from localStorage:', err);
      } finally {
        setIsHydrated(true);
      }
    }, 0);

    return () => clearTimeout(timeoutId);
  }, [
    storageKey,
    paperId,
    attemptId,
    requireServerTimer,
    totalQuestions,
    durationMinutes,
    initialPalette,
    questionIds,
  ]);

  // 2. Persist state back to attempt-scoped localStorage whenever it changes
  useEffect(() => {
    if (!isHydrated || typeof window === 'undefined') return;
    if (requireServerTimer && !attemptId && !serverAnchorRef.current) return;

    try {
      const payload: CBTAttemptRecoveryPayload = {
        paperId,
        attemptId,
        currentQuestionIndex,
        responses,
        paletteStatus,
        secondsRemaining,
        isSubmitted,
        savedAt: Date.now(),
      };
      localStorage.setItem(storageKey, JSON.stringify(payload));
    } catch (err) {
      console.error('[useCBT] Failed to save state to localStorage:', err);
    }
  }, [
    isHydrated,
    requireServerTimer,
    attemptId,
    storageKey,
    paperId,
    currentQuestionIndex,
    responses,
    paletteStatus,
    secondsRemaining,
    isSubmitted,
  ]);

  // 3. Server-anchored countdown timer (recalculates from expiresAt + serverClockOffset on every tick & focus)
  useEffect(() => {
    if (!isHydrated || isSubmitted) return;
    if (requireServerTimer && !serverAnchorRef.current) return;

    const triggerExpiry = () => {
      if (!autoSubmitCalledRef.current) {
        autoSubmitCalledRef.current = true;
        setSecondsRemaining(0);
        setIsDeadlineElapsed(true);
        if (onAutoSubmit) {
          onAutoSubmit();
        }
      }
    };

    const tick = () => {
      const anchoredRemaining = computeRemainingFromAnchor();
      if (anchoredRemaining !== null) {
        setSecondsRemaining(anchoredRemaining);
        if (anchoredRemaining <= 0) {
          triggerExpiry();
        }
        return;
      }

      setSecondsRemaining((prev) => {
        if (prev <= 1) {
          triggerExpiry();
          return 0;
        }
        return prev - 1;
      });
    };

    const initialAnchored = computeRemainingFromAnchor();
    if (initialAnchored !== null) {
      if (initialAnchored <= 0) {
        triggerExpiry();
        return;
      }
    } else if (secondsRemaining <= 0) {
      triggerExpiry();
      return;
    }

    const timer = setInterval(tick, 1000);
    const onVisibilityOrFocus = () => {
      const latestAnchored = computeRemainingFromAnchor();
      if (latestAnchored !== null) {
        setSecondsRemaining(latestAnchored);
        if (latestAnchored <= 0) {
          triggerExpiry();
        }
      }
    };

    if (typeof window !== 'undefined') {
      window.addEventListener('focus', onVisibilityOrFocus);
      document.addEventListener('visibilitychange', onVisibilityOrFocus);
    }

    return () => {
      clearInterval(timer);
      if (typeof window !== 'undefined') {
        window.removeEventListener('focus', onVisibilityOrFocus);
        document.removeEventListener('visibilitychange', onVisibilityOrFocus);
      }
    };
  }, [
    isHydrated,
    isSubmitted,
    requireServerTimer,
    secondsRemaining,
    onAutoSubmit,
    computeRemainingFromAnchor,
  ]);

  // Navigation helpers
  const goToQuestion = useCallback(
    (index: number) => {
      if (index < 0 || index >= totalQuestions) return;
      const targetId = questionIds[index];

      setPaletteStatus((prev) => {
        if (targetId && prev[targetId] === 'not_visited') {
          return { ...prev, [targetId]: 'unanswered' };
        }
        return prev;
      });

      setCurrentQuestionIndex(index);
    },
    [questionIds, totalQuestions]
  );

  const goToNext = useCallback(() => {
    if (currentQuestionIndex < totalQuestions - 1) {
      goToQuestion(currentQuestionIndex + 1);
    }
  }, [currentQuestionIndex, totalQuestions, goToQuestion]);

  const goToPrevious = useCallback(() => {
    if (currentQuestionIndex > 0) {
      goToQuestion(currentQuestionIndex - 1);
    }
  }, [currentQuestionIndex, goToQuestion]);

  // Option selection
  const selectOption = useCallback(
    (questionId: string, option: OptionChoice) => {
      if (isSubmitted || isDeadlineElapsed) return;

      setResponses((prev) => ({
        ...prev,
        [questionId]: option,
      }));

      setPaletteStatus((prev) => ({
        ...prev,
        [questionId]: 'answered',
      }));
    },
    [isSubmitted, isDeadlineElapsed]
  );

  // Clear current response
  const clearResponse = useCallback(
    (questionId: string) => {
      if (isSubmitted || isDeadlineElapsed) return;

      setResponses((prev) => {
        const next = { ...prev };
        delete next[questionId];
        return next;
      });

      setPaletteStatus((prev) => ({
        ...prev,
        [questionId]: 'unanswered',
      }));
    },
    [isSubmitted, isDeadlineElapsed]
  );

  // Toggle Marked for Review
  const toggleMarkForReview = useCallback(
    (questionId: string) => {
      if (isSubmitted || isDeadlineElapsed) return;

      setPaletteStatus((prev) => {
        const current = prev[questionId];
        if (current === 'marked_for_review') {
          return {
            ...prev,
            [questionId]: responses[questionId] ? 'answered' : 'unanswered',
          };
        }
        return {
          ...prev,
          [questionId]: 'marked_for_review',
        };
      });
    },
    [isSubmitted, isDeadlineElapsed, responses]
  );

  // Submit action
  const submitExam = useCallback(() => {
    setIsSubmitted(true);
  }, []);

  // Reset exam (clear progress & server anchor)
  const resetExam = useCallback(() => {
    if (typeof window !== 'undefined') {
      localStorage.removeItem(storageKey);
    }
    serverAnchorRef.current = null;
    autoSubmitCalledRef.current = false;
    setCurrentQuestionIndex(0);
    setResponses({});
    setPaletteStatus(initialPalette);
    setSecondsRemaining(durationMinutes * 60);
    setIsDeadlineElapsed(false);
    setIsSubmitted(false);
  }, [storageKey, initialPalette, durationMinutes]);

  const syncServerClock = useCallback((serverTimeIso: string, expiresAtIso: string) => {
    const clampedExpiresAtMs = clampSyncedExpiresAtMs(
      serverAnchorRef.current?.expiresAtMs,
      expiresAtIso
    );
    if (!Number.isFinite(clampedExpiresAtMs)) return;
    const serverOffsetMs = computeServerClockOffsetMs(
      serverTimeIso,
      Date.now(),
      serverAnchorRef.current?.serverOffsetMs ?? 0
    );

    serverAnchorRef.current = { expiresAtMs: clampedExpiresAtMs, serverOffsetMs };
    setSecondsRemaining(
      computeRemainingSecondsFromServerAnchor(clampedExpiresAtMs, serverOffsetMs)
    );
  }, []);

  const applyServerAttemptSnapshot = useCallback(
    (snapshot: {
      attemptId?: string;
      expiresAt: string;
      serverTime?: string;
      orderedQuestionIds?: readonly string[];
      responses?: Record<string, string>;
      paletteStatus?: Record<string, string>;
    }) => {
      const expiresAtMs = Date.parse(snapshot.expiresAt);
      const serverOffsetMs = computeServerClockOffsetMs(snapshot.serverTime, Date.now(), 0);

      if (Number.isFinite(expiresAtMs)) {
        serverAnchorRef.current = { expiresAtMs, serverOffsetMs };
        setSecondsRemaining(computeRemainingSecondsFromServerAnchor(expiresAtMs, serverOffsetMs));
      }

      const activeIds =
        snapshot.orderedQuestionIds && snapshot.orderedQuestionIds.length > 0
          ? snapshot.orderedQuestionIds
          : questionIdsRef.current;

      const merged = mergeAttemptRecoveryState({
        paperId,
        attemptId: snapshot.attemptId,
        orderedQuestionIds: activeIds,
        serverResponses: snapshot.responses,
        serverPaletteStatus: snapshot.paletteStatus,
        storage: typeof window !== 'undefined' ? window.localStorage : null,
      });

      setResponses(merged.responses);
      setPaletteStatus(merged.paletteStatus);
      setCurrentQuestionIndex(merged.currentQuestionIndex);
    },
    [paperId]
  );

  // Summary counts for UI & Submit Modal
  const stats = useMemo(() => {
    let answered = 0;
    let unanswered = 0;
    let markedForReview = 0;
    let notVisited = 0;

    questionIds.forEach((id) => {
      const status = paletteStatus[id] || 'not_visited';
      switch (status) {
        case 'answered':
          answered++;
          break;
        case 'unanswered':
          unanswered++;
          break;
        case 'marked_for_review':
          markedForReview++;
          break;
        case 'not_visited':
        default:
          notVisited++;
          break;
      }
    });

    return {
      answered,
      unanswered,
      markedForReview,
      notVisited,
      total: totalQuestions,
    };
  }, [questionIds, paletteStatus, totalQuestions]);

  const currentQuestionId = questionIds[currentQuestionIndex] || '';

  return {
    isHydrated,
    currentQuestionIndex,
    currentQuestionId,
    responses,
    paletteStatus,
    secondsRemaining,
    isDeadlineElapsed,
    isSubmitted,
    stats,
    selectOption,
    clearResponse,
    toggleMarkForReview,
    goToQuestion,
    goToNext,
    goToPrevious,
    submitExam,
    resetExam,
    syncServerClock,
    applyServerAttemptSnapshot,
  };
}

export default useCBT;
