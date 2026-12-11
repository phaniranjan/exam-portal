'use client';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import {
  Bookmark,
  BookOpen,
  ChevronLeft,
  ChevronRight,
  GraduationCap,
  PlayCircle,
  RotateCcw,
} from 'lucide-react';
import { MathText } from '@/components/exam/MathText';
import { formatTargetClassLabel } from '@/lib/utils';
import type { PublicExamPaperBundle } from '@/src/application/dto/exam';

type OptionChoice = 'A' | 'B' | 'C' | 'D';
const OPTION_KEYS: readonly OptionChoice[] = ['A', 'B', 'C', 'D'];

interface PracticePaperClientProps {
  readonly bundle: PublicExamPaperBundle;
  readonly initialBookmarkedIds: readonly string[];
  readonly initialQuestionId?: string | null;
}

export default function PracticePaperClient({
  bundle,
  initialBookmarkedIds,
  initialQuestionId = null,
}: PracticePaperClientProps) {
  const { paper, questions, passages, exam } = bundle;

  const initialIndex = useMemo(() => {
    if (!initialQuestionId) return 0;
    const found = questions.findIndex((q) => q.id === initialQuestionId);
    return found >= 0 ? found : 0;
  }, [questions, initialQuestionId]);

  const [currentIndex, setCurrentIndex] = useState<number>(initialIndex);
  const [scratchResponses, setScratchResponses] = useState<Record<string, OptionChoice>>({});
  const [bookmarkedSet, setBookmarkedSet] = useState<Set<string>>(
    () => new Set(initialBookmarkedIds)
  );
  const [togglingQuestionId, setTogglingQuestionId] = useState<string | null>(null);
  const [bookmarkError, setBookmarkError] = useState<string | null>(null);

  const currentQuestion = questions[currentIndex] ?? questions[0] ?? null;
  const currentPassage = useMemo(
    () => passages.find((p) => p.id === currentQuestion?.passage_id) ?? null,
    [passages, currentQuestion]
  );

  async function handleToggleBookmark(questionId: string) {
    setBookmarkError(null);
    setTogglingQuestionId(questionId);
    const currentlyBookmarked = bookmarkedSet.has(questionId);

    try {
      const res = currentlyBookmarked
        ? await fetch(
            `/api/student/bookmarks/${encodeURIComponent(questionId)}?mode=practice`,
            {
              method: 'DELETE',
              credentials: 'include',
            }
          )
        : await fetch('/api/student/bookmarks', {
            method: 'POST',
            credentials: 'include',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ questionId, mode: 'practice' }),
          });

      const body = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setBookmarkError(body.error ?? 'Could not update bookmark right now.');
        return;
      }

      setBookmarkedSet((prev) => {
        const next = new Set(prev);
        if (currentlyBookmarked) {
          next.delete(questionId);
        } else {
          next.add(questionId);
        }
        return next;
      });
    } catch {
      setBookmarkError('Network error while saving bookmark. Please try again.');
    } finally {
      setTogglingQuestionId(null);
    }
  }

  if (!currentQuestion) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 dark:bg-slate-950 p-4">
        <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-6 text-center space-y-3 max-w-md w-full">
          <p className="font-semibold text-slate-900 dark:text-slate-100">
            No questions available for practice in this paper.
          </p>
          <Link
            href="/dashboard"
            className="inline-flex items-center px-4 py-2 rounded-xl bg-blue-600 text-white text-sm font-semibold"
          >
            Back to Dashboard
          </Link>
        </div>
      </div>
    );
  }

  const isBookmarked = bookmarkedSet.has(currentQuestion.id);
  const selectedChoice = scratchResponses[currentQuestion.id];

  return (
    <div className="min-h-screen bg-slate-100 dark:bg-slate-950 flex flex-col">
      {/* Untimed Practice Header */}
      <header className="sticky top-0 z-20 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-3">
          <div className="flex items-center space-x-3 min-w-0">
            <Link
              href="/dashboard"
              className="w-9 h-9 rounded-xl bg-blue-600 text-white flex items-center justify-center shrink-0"
              aria-label="Back to student dashboard"
            >
              <GraduationCap className="w-5 h-5" />
            </Link>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="text-xs font-bold uppercase px-2 py-0.5 rounded-md bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200 shrink-0">
                  Practice Mode
                </span>
                <span className="text-xs font-semibold text-slate-500 dark:text-slate-400 truncate">
                  {exam?.name ?? 'Exam'} • {formatTargetClassLabel(paper.target_class)}
                </span>
              </div>
              <h1 className="text-sm sm:text-base font-extrabold text-slate-900 dark:text-slate-100 truncate">
                {paper.title}
              </h1>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <Link
              href="/bookmarks"
              className="inline-flex items-center space-x-1.5 px-3 py-2 rounded-xl border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/60 text-amber-800 dark:text-amber-200 text-xs sm:text-sm font-semibold hover:bg-amber-100 transition-colors"
            >
              <Bookmark className="w-4 h-4" />
              <span>Bookmarks ({bookmarkedSet.size})</span>
            </Link>

            <Link
              href={`/test/${paper.id}`}
              className="inline-flex items-center space-x-1.5 px-3 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs sm:text-sm font-semibold transition-colors"
            >
              <PlayCircle className="w-4 h-4" />
              <span className="hidden sm:inline">Take Timed Exam</span>
            </Link>
          </div>
        </div>
      </header>

      <div className="bg-emerald-50 dark:bg-emerald-950/40 border-b border-emerald-200 dark:border-emerald-800/60 px-4 py-2 text-center text-xs sm:text-sm text-emerald-900 dark:text-emerald-200">
        Practice Mode (Untimed) — Bookmarks are saved to your revision list and never create or alter official exam attempts or scores.
      </div>

      {bookmarkError && (
        <div
          role="alert"
          className="bg-rose-600 text-white px-4 py-2 text-center text-xs sm:text-sm font-medium"
        >
          {bookmarkError}
        </div>
      )}

      <main className="flex-1 max-w-6xl w-full mx-auto p-4 sm:p-6 flex flex-col lg:flex-row gap-6">
        {/* Practice Question Workspace */}
        <section className="flex-1 bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-xs overflow-hidden flex flex-col">
          <div className="px-5 py-4 bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <span className="font-bold text-slate-900 dark:text-slate-100 text-sm sm:text-base">
                Question {currentIndex + 1} of {questions.length}
              </span>
              <span className="text-xs font-medium px-2.5 py-0.5 rounded-full bg-slate-200 dark:bg-slate-700 text-slate-800 dark:text-slate-200">
                {currentQuestion.section}
              </span>
            </div>

            <button
              type="button"
              onClick={() => void handleToggleBookmark(currentQuestion.id)}
              disabled={togglingQuestionId === currentQuestion.id}
              aria-pressed={isBookmarked}
              className={`inline-flex items-center space-x-1.5 px-3.5 py-1.5 rounded-xl border text-xs sm:text-sm font-bold transition-colors disabled:opacity-60 ${
                isBookmarked
                  ? 'border-amber-400 bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-200 dark:border-amber-700'
                  : 'border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700'
              }`}
            >
              <Bookmark className={`w-4 h-4 ${isBookmarked ? 'fill-amber-600 text-amber-600' : ''}`} />
              <span>{isBookmarked ? 'Bookmarked' : 'Bookmark Question'}</span>
            </button>
          </div>

          <div className="flex-1 p-5 sm:p-6 space-y-6">
            {currentPassage && (
              <div className="p-4 sm:p-5 rounded-xl bg-amber-50/70 dark:bg-amber-950/20 border border-amber-200 dark:border-amber-800/60 space-y-2">
                <div className="flex items-center space-x-2 text-amber-800 dark:text-amber-300 font-semibold text-sm">
                  <BookOpen className="w-4 h-4" />
                  <span>Reading Passage: {currentPassage.title || 'Comprehension'}</span>
                </div>
                <p className="text-sm text-slate-700 dark:text-slate-300 whitespace-pre-line leading-relaxed">
                  {currentPassage.content}
                </p>
              </div>
            )}

            <div className="text-base sm:text-lg font-medium text-slate-900 dark:text-slate-100 leading-relaxed">
              <MathText text={currentQuestion.question_text} />
            </div>

            <div className="space-y-3">
              {OPTION_KEYS.map((key) => {
                const optionText = currentQuestion.options[key];
                if (!optionText) return null;
                const isSelected = selectedChoice === key;
                return (
                  <button
                    key={key}
                    type="button"
                    onClick={() =>
                      setScratchResponses((prev) => ({
                        ...prev,
                        [currentQuestion.id]: key,
                      }))
                    }
                    className={`w-full text-left p-4 rounded-xl border-2 transition-all flex items-center space-x-4 ${
                      isSelected
                        ? 'border-blue-600 bg-blue-50 dark:bg-blue-950/40 text-blue-950 dark:text-blue-100'
                        : 'border-slate-200 dark:border-slate-700 hover:border-slate-300 bg-white dark:bg-slate-800/40 text-slate-800 dark:text-slate-200'
                    }`}
                  >
                    <span
                      className={`w-8 h-8 rounded-full flex items-center justify-center font-bold text-sm shrink-0 ${
                        isSelected
                          ? 'bg-blue-600 text-white'
                          : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border border-slate-300 dark:border-slate-600'
                      }`}
                    >
                      {key}
                    </span>
                    <span className="text-sm sm:text-base">
                      <MathText text={optionText} />
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="px-5 py-4 bg-slate-50 dark:bg-slate-800/60 border-t border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
            <button
              type="button"
              disabled={currentIndex === 0}
              onClick={() => setCurrentIndex((idx) => Math.max(0, idx - 1))}
              className="inline-flex items-center space-x-1.5 px-4 py-2 rounded-xl border border-slate-300 dark:border-slate-700 text-sm font-semibold text-slate-700 dark:text-slate-200 disabled:opacity-40"
            >
              <ChevronLeft className="w-4 h-4" />
              <span>Previous</span>
            </button>

            <button
              type="button"
              onClick={() =>
                setScratchResponses((prev) => {
                  const next = { ...prev };
                  delete next[currentQuestion.id];
                  return next;
                })
              }
              disabled={!selectedChoice}
              className="inline-flex items-center space-x-1.5 px-3 py-2 rounded-xl text-xs sm:text-sm font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 disabled:opacity-40"
            >
              <RotateCcw className="w-4 h-4" />
              <span>Clear Choice</span>
            </button>

            <button
              type="button"
              disabled={currentIndex >= questions.length - 1}
              onClick={() =>
                setCurrentIndex((idx) => Math.min(questions.length - 1, idx + 1))
              }
              className="inline-flex items-center space-x-1.5 px-4 py-2 rounded-xl bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 text-sm font-semibold disabled:opacity-40"
            >
              <span>Next</span>
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>
        </section>

        {/* Practice Question Navigator */}
        <aside className="w-full lg:w-72 shrink-0 bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-5 space-y-4 h-fit">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100">
              Question Navigator
            </h2>
            <span className="text-xs text-slate-500">{questions.length} items</span>
          </div>

          <div className="grid grid-cols-5 gap-2">
            {questions.map((q, idx) => {
              const isCurrent = idx === currentIndex;
              const qBookmarked = bookmarkedSet.has(q.id);
              return (
                <button
                  key={q.id}
                  type="button"
                  onClick={() => setCurrentIndex(idx)}
                  className={`h-10 rounded-lg font-bold text-xs relative border transition-colors ${
                    isCurrent
                      ? 'bg-blue-600 text-white border-blue-600'
                      : qBookmarked
                        ? 'bg-amber-50 text-amber-900 border-amber-300 dark:bg-amber-950/60 dark:text-amber-200 dark:border-amber-700'
                        : 'bg-slate-50 text-slate-700 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700'
                  }`}
                >
                  {q.question_number}
                </button>
              );
            })}
          </div>

          <p className="text-xs text-slate-500 dark:text-slate-400">
            Amber buttons indicate questions currently bookmarked for your revision list.
          </p>
        </aside>
      </main>
    </div>
  );
}
