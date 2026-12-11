'use client';

import { useState, useEffect, useCallback, useMemo, useRef } from 'react';

export type PaletteStatus = 'not_visited' | 'unanswered' | 'answered' | 'marked_for_review';
export type OptionChoice = 'A' | 'B' | 'C' | 'D';

interface CBTStoragePayload {
  paperId: string;
  currentQuestionIndex: number;
  responses: Record<string, OptionChoice>;
  paletteStatus: Record<string, PaletteStatus>;
  secondsRemaining: number;
  isSubmitted: boolean;
  savedAt: number;
}

interface UseCBTOptions {
  paperId: string;
  questionIds: string[];
  durationMinutes: number;
  onAutoSubmit?: () => void;
}

export function useCBT({
  paperId,
  questionIds,
  durationMinutes,
  onAutoSubmit,
}: UseCBTOptions) {
  const totalQuestions = questionIds.length;
  const storageKey = `cbt_attempt_${paperId}`;

  // Initial palette setup: question 0 starts as 'unanswered', others 'not_visited'
  const initialPalette = useMemo<Record<string, PaletteStatus>>(() => {
    const statusMap: Record<string, PaletteStatus> = {};
    questionIds.forEach((id, index) => {
      statusMap[id] = index === 0 ? 'unanswered' : 'not_visited';
    });
    return statusMap;
  }, [questionIds]);

  const [isHydrated, setIsHydrated] = useState(false);
  const [currentQuestionIndex, setCurrentQuestionIndex] = useState(0);
  const [responses, setResponses] = useState<Record<string, OptionChoice>>({});
  const [paletteStatus, setPaletteStatus] = useState<Record<string, PaletteStatus>>(initialPalette);
  const [secondsRemaining, setSecondsRemaining] = useState<number>(durationMinutes * 60);
  const [isSubmitted, setIsSubmitted] = useState<boolean>(false);

  const autoSubmitCalledRef = useRef(false);

  // 1. Hydrate from localStorage on client mount
  useEffect(() => {
    if (typeof window === 'undefined') return;

    const timeoutId = setTimeout(() => {
      try {
        const raw = localStorage.getItem(storageKey);
        if (raw) {
          const parsed: CBTStoragePayload = JSON.parse(raw);
          if (parsed.paperId === paperId) {
            setCurrentQuestionIndex(
              parsed.currentQuestionIndex >= 0 && parsed.currentQuestionIndex < totalQuestions
                ? parsed.currentQuestionIndex
                : 0
            );
            setResponses(parsed.responses || {});

            // Merge loaded status with default in case question list evolved
            const mergedStatus: Record<string, PaletteStatus> = { ...initialPalette, ...(parsed.paletteStatus || {}) };
            // Ensure current question is at least 'unanswered' if it was 'not_visited'
            const currentId = questionIds[parsed.currentQuestionIndex || 0];
            if (currentId && mergedStatus[currentId] === 'not_visited') {
              mergedStatus[currentId] = 'unanswered';
            }
            setPaletteStatus(mergedStatus);

            // Calculate elapsed wall-clock time
            const elapsedSeconds = Math.max(0, Math.floor((Date.now() - parsed.savedAt) / 1000));
            const updatedRemaining = Math.max(0, (parsed.secondsRemaining ?? durationMinutes * 60) - elapsedSeconds);
            setSecondsRemaining(updatedRemaining);
            setIsSubmitted(Boolean(parsed.isSubmitted));
          }
        }
      } catch (err) {
        console.error('[useCBT] Failed to restore progress from localStorage:', err);
      } finally {
        setIsHydrated(true);
      }
    }, 0);

    return () => clearTimeout(timeoutId);
  }, [storageKey, paperId, totalQuestions, durationMinutes, initialPalette, questionIds]);

  // 2. Persist state back to localStorage whenever it changes
  useEffect(() => {
    if (!isHydrated || typeof window === 'undefined') return;

    try {
      const payload: CBTStoragePayload = {
        paperId,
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
  }, [isHydrated, storageKey, paperId, currentQuestionIndex, responses, paletteStatus, secondsRemaining, isSubmitted]);

  // 3. Countdown timer
  useEffect(() => {
    if (!isHydrated || isSubmitted) return;

    if (secondsRemaining <= 0) {
      if (!autoSubmitCalledRef.current) {
        autoSubmitCalledRef.current = true;
        setIsSubmitted(true);
        if (onAutoSubmit) {
          onAutoSubmit();
        }
      }
      return;
    }

    const timer = setInterval(() => {
      setSecondsRemaining((prev) => {
        if (prev <= 1) {
          clearInterval(timer);
          if (!autoSubmitCalledRef.current) {
            autoSubmitCalledRef.current = true;
            setIsSubmitted(true);
            if (onAutoSubmit) {
              onAutoSubmit();
            }
          }
          return 0;
        }
        return prev - 1;
      });
    }, 1000);

    return () => clearInterval(timer);
  }, [isHydrated, isSubmitted, secondsRemaining, onAutoSubmit]);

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
      if (isSubmitted) return;

      setResponses((prev) => ({
        ...prev,
        [questionId]: option,
      }));

      setPaletteStatus((prev) => {
        // If question was marked for review, keep it marked for review or update to answered
        // Standard CBT: selecting answer marks as 'answered' unless candidate explicitly flags it
        return {
          ...prev,
          [questionId]: 'answered',
        };
      });
    },
    [isSubmitted]
  );

  // Clear current response
  const clearResponse = useCallback(
    (questionId: string) => {
      if (isSubmitted) return;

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
    [isSubmitted]
  );

  // Toggle Marked for Review
  const toggleMarkForReview = useCallback(
    (questionId: string) => {
      if (isSubmitted) return;

      setPaletteStatus((prev) => {
        const current = prev[questionId];
        if (current === 'marked_for_review') {
          // Revert back to answered if response exists, else unanswered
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
    [isSubmitted, responses]
  );

  // Submit action
  const submitExam = useCallback(() => {
    setIsSubmitted(true);
  }, []);

  // Reset exam (clear progress)
  const resetExam = useCallback(() => {
    if (typeof window !== 'undefined') {
      localStorage.removeItem(storageKey);
    }
    setCurrentQuestionIndex(0);
    setResponses({});
    setPaletteStatus(initialPalette);
    setSecondsRemaining(durationMinutes * 60);
    setIsSubmitted(false);
    autoSubmitCalledRef.current = false;
  }, [storageKey, initialPalette, durationMinutes]);

  const applyServerAttemptSnapshot = useCallback(
    (snapshot: {
      expiresAt: string;
      responses?: Record<string, string>;
      paletteStatus?: Record<string, string>;
    }) => {
      const expiresMs = Date.parse(snapshot.expiresAt);
      if (Number.isFinite(expiresMs)) {
        const remaining = Math.max(0, Math.floor((expiresMs - Date.now()) / 1000));
        setSecondsRemaining(remaining);
      }

      if (snapshot.responses && Object.keys(snapshot.responses).length > 0) {
        const sanitized: Record<string, OptionChoice> = {};
        for (const [qId, choice] of Object.entries(snapshot.responses)) {
          if (choice === 'A' || choice === 'B' || choice === 'C' || choice === 'D') {
            sanitized[qId] = choice;
          }
        }
        setResponses((prev) => ({
          ...sanitized,
          ...prev,
        }));
      }

      if (snapshot.paletteStatus && Object.keys(snapshot.paletteStatus).length > 0) {
        setPaletteStatus((prev) => ({
          ...prev,
          ...(snapshot.paletteStatus as Record<string, PaletteStatus>),
        }));
      }
    },
    []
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
    applyServerAttemptSnapshot,
  };
}

export default useCBT;
