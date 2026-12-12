'use client';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import {
  ArrowRight,
  Bookmark,
  BookOpen,
  GraduationCap,
  RefreshCw,
  Search,
  Trash2,
} from 'lucide-react';
import { MathText } from '@/components/exam/MathText';
import { formatTargetClassLabel } from '@/lib/utils';
import type {
  StudentBookmarkItemDto,
  StudentBookmarksListDto,
} from '@/src/application/dto/studentBookmarks';

interface BookmarksClientProps {
  readonly initialData: StudentBookmarksListDto | null;
  readonly errorMessage?: string | null;
}

function formatSavedDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'Recently saved';
  return d.toLocaleDateString('en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
}

export default function BookmarksClient({
  initialData,
  errorMessage = null,
}: BookmarksClientProps) {
  const [data, setData] = useState<StudentBookmarksListDto | null>(initialData);
  const [bookmarks, setBookmarks] = useState<readonly StudentBookmarkItemDto[]>(
    initialData?.bookmarks ?? []
  );
  const [selectedExam, setSelectedExam] = useState<string>('all');
  const [selectedPaperId, setSelectedPaperId] = useState<string>('all');
  const [selectedSection, setSelectedSection] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [removingQuestionId, setRemovingQuestionId] = useState<string | null>(null);
  const [isRefreshing, setIsRefreshing] = useState<boolean>(false);
  const [loadError, setLoadError] = useState<string | null>(errorMessage);
  const [actionError, setActionError] = useState<string | null>(null);

  async function handleRefreshBookmarks() {
    setIsRefreshing(true);
    setLoadError(null);
    try {
      const res = await fetch('/api/student/bookmarks?page=1&pageSize=50', {
        method: 'GET',
        credentials: 'include',
        cache: 'no-store',
      });
      const body = (await res.json().catch(() => ({}))) as StudentBookmarksListDto & {
        error?: string;
      };
      if (!res.ok) {
        setLoadError(body.error ?? 'We could not load your saved bookmarks right now.');
        return;
      }
      setData(body);
      setBookmarks(body.bookmarks ?? []);
    } catch {
      setLoadError('Network error while loading bookmarks. Please try again.');
    } finally {
      setIsRefreshing(false);
    }
  }

  const examOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const opt of data?.availableExams ?? []) {
      map.set(opt.slug, opt.name);
    }
    for (const item of bookmarks) {
      if (item.examSlug) {
        map.set(item.examSlug, item.examName ?? item.examSlug.toUpperCase());
      }
    }
    return Array.from(map.entries())
      .map(([slug, name]) => ({ slug, name }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [data?.availableExams, bookmarks]);

  const paperOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const item of bookmarks) {
      map.set(item.paperId, item.paperTitle);
    }
    return Array.from(map.entries())
      .map(([id, title]) => ({ id, title }))
      .sort((a, b) => a.title.localeCompare(b.title));
  }, [bookmarks]);

  const sectionOptions = useMemo(() => {
    const set = new Set<string>();
    for (const item of bookmarks) {
      if (item.section) set.add(item.section);
    }
    return Array.from(set.values()).sort((a, b) => a.localeCompare(b));
  }, [bookmarks]);

  const filteredBookmarks = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return bookmarks.filter((item) => {
      if (selectedExam !== 'all' && (item.examSlug ?? '').toLowerCase() !== selectedExam.toLowerCase()) {
        return false;
      }
      if (selectedPaperId !== 'all' && item.paperId !== selectedPaperId) {
        return false;
      }
      if (selectedSection !== 'all' && item.section.toLowerCase() !== selectedSection.toLowerCase()) {
        return false;
      }
      if (q) {
        const hay = `${item.questionText} ${item.paperTitle} ${item.section}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [bookmarks, selectedExam, selectedPaperId, selectedSection, searchQuery]);

  async function handleRemoveBookmark(questionId: string) {
    setActionError(null);
    setRemovingQuestionId(questionId);
    try {
      const res = await fetch(`/api/student/bookmarks/${encodeURIComponent(questionId)}`, {
        method: 'DELETE',
        credentials: 'include',
      });
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setActionError(body.error ?? 'Could not remove bookmark right now.');
        return;
      }
      setBookmarks((prev) => prev.filter((item) => item.questionId !== questionId));
    } catch {
      setActionError('Network error while removing bookmark. Please try again.');
    } finally {
      setRemovingQuestionId(null);
    }
  }

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 flex flex-col">
      <header className="sticky top-0 z-20 border-b border-slate-200 dark:border-slate-800 bg-white/95 dark:bg-slate-900/95 backdrop-blur-xs">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between gap-4">
          <Link href="/dashboard" className="flex items-center space-x-2.5">
            <div className="w-9 h-9 rounded-xl bg-blue-600 text-white flex items-center justify-center shadow-xs">
              <GraduationCap className="w-5 h-5" />
            </div>
            <div>
              <span className="font-extrabold text-slate-900 dark:text-slate-100 text-base sm:text-lg leading-none block">
                ExamPortal
              </span>
              <span className="text-xs text-slate-500 dark:text-slate-400">
                Saved Practice Bookmarks
              </span>
            </div>
          </Link>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void handleRefreshBookmarks()}
              disabled={isRefreshing}
              aria-label="Refresh bookmarks"
              className="inline-flex items-center space-x-1.5 px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs sm:text-sm font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors disabled:opacity-60"
            >
              <RefreshCw className={`w-4 h-4 ${isRefreshing ? 'animate-spin' : ''}`} />
              <span>{isRefreshing ? 'Refreshing...' : 'Refresh'}</span>
            </button>
            <Link
              href="/results"
              className="inline-flex items-center px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs sm:text-sm font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
            >
              My Results
            </Link>
            <Link
              href="/dashboard"
              className="inline-flex items-center px-3.5 py-2 rounded-xl bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 text-xs sm:text-sm font-semibold hover:bg-slate-800 dark:hover:bg-white transition-colors"
            >
              Back to Dashboard
            </Link>
          </div>
        </div>
      </header>

      <main className="flex-1 max-w-6xl w-full mx-auto px-4 sm:px-6 lg:px-8 py-6 sm:py-10 space-y-6">
        {loadError && (
          <div
            role="alert"
            className="rounded-2xl border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/50 px-5 py-4 text-sm text-amber-900 dark:text-amber-200 flex flex-wrap items-center justify-between gap-3"
          >
            <span>{loadError}</span>
            <button
              type="button"
              onClick={() => void handleRefreshBookmarks()}
              disabled={isRefreshing}
              className="px-3.5 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold transition-colors disabled:opacity-60"
            >
              {isRefreshing ? 'Loading...' : 'Retry'}
            </button>
          </div>
        )}

        {actionError && (
          <div
            role="alert"
            className="rounded-2xl border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/50 px-5 py-3 text-sm text-rose-900 dark:text-rose-200"
          >
            {actionError}
          </div>
        )}

        {data && (
          <>
            {/* Header Summary */}
            <section className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-5 sm:p-6 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="inline-flex items-center space-x-1.5 text-xs font-bold uppercase tracking-wider px-2.5 py-1 rounded-md bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-200">
                    <Bookmark className="w-3.5 h-3.5" />
                    <span>Saved Practice Bookmarks</span>
                  </span>
                  <span className="text-xs font-semibold px-2.5 py-1 rounded-md bg-blue-100 text-blue-800 dark:bg-blue-950 dark:text-blue-200">
                    {formatTargetClassLabel(data.profile.targetClass)}
                  </span>
                </div>
                <h1 className="text-xl sm:text-2xl font-extrabold text-slate-900 dark:text-slate-100">
                  {data.profile.displayName}&apos;s Revision List
                </h1>
                <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400">
                  Bookmarks belong to your practice revision list and never modify historical papers or submitted exam scores.
                </p>
              </div>

              <div className="bg-slate-50 dark:bg-slate-800 rounded-xl px-5 py-3 text-center shrink-0">
                <div className="text-2xl font-extrabold text-slate-900 dark:text-slate-100">
                  {bookmarks.length}
                </div>
                <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
                  Saved {bookmarks.length === 1 ? 'Question' : 'Questions'}
                </div>
              </div>
            </section>

            {/* Filter Controls */}
            {bookmarks.length > 0 && (
              <section className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                <div>
                  <label
                    htmlFor="bookmark-exam-filter"
                    className="block text-xs font-semibold text-slate-500 mb-1"
                  >
                    Filter by exam
                  </label>
                  <select
                    id="bookmark-exam-filter"
                    value={selectedExam}
                    onChange={(e) => setSelectedExam(e.target.value)}
                    className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-sm text-slate-800 dark:text-slate-100"
                  >
                    <option value="all">All Examinations</option>
                    {examOptions.map((opt) => (
                      <option key={opt.slug} value={opt.slug}>
                        {opt.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label
                    htmlFor="bookmark-paper-filter"
                    className="block text-xs font-semibold text-slate-500 mb-1"
                  >
                    Filter by paper
                  </label>
                  <select
                    id="bookmark-paper-filter"
                    value={selectedPaperId}
                    onChange={(e) => setSelectedPaperId(e.target.value)}
                    className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-sm text-slate-800 dark:text-slate-100"
                  >
                    <option value="all">All Papers</option>
                    {paperOptions.map((opt) => (
                      <option key={opt.id} value={opt.id}>
                        {opt.title}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label
                    htmlFor="bookmark-section-filter"
                    className="block text-xs font-semibold text-slate-500 mb-1"
                  >
                    Filter by section
                  </label>
                  <select
                    id="bookmark-section-filter"
                    value={selectedSection}
                    onChange={(e) => setSelectedSection(e.target.value)}
                    className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-sm text-slate-800 dark:text-slate-100"
                  >
                    <option value="all">All Sections</option>
                    {sectionOptions.map((sec) => (
                      <option key={sec} value={sec}>
                        {sec}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label
                    htmlFor="bookmark-search-input"
                    className="block text-xs font-semibold text-slate-500 mb-1"
                  >
                    Search question
                  </label>
                  <div className="relative">
                    <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      id="bookmark-search-input"
                      type="text"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder="Keyword or topic..."
                      className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 pl-9 pr-3 py-2 text-sm text-slate-800 dark:text-slate-100"
                    />
                  </div>
                </div>
              </section>
            )}

            {/* Bookmarks List */}
            {filteredBookmarks.length === 0 ? (
              <div className="bg-white dark:bg-slate-900 rounded-2xl border border-dashed border-slate-300 dark:border-slate-700 p-10 text-center space-y-3">
                <BookOpen className="w-9 h-9 text-slate-400 mx-auto" />
                <h2 className="text-lg font-bold text-slate-900 dark:text-slate-100">
                  {bookmarks.length === 0
                    ? 'No bookmarked questions yet'
                    : 'No bookmarks match your filters'}
                </h2>
                <p className="text-sm text-slate-500 dark:text-slate-400 max-w-md mx-auto">
                  {bookmarks.length === 0
                    ? 'Open any paper in Practice Mode and click Bookmark Question to save tricky questions for focused revision.'
                    : 'Try clearing one of your exam, paper, section, or search filters.'}
                </p>
                {bookmarks.length === 0 ? (
                  <Link
                    href="/dashboard"
                    className="inline-flex items-center space-x-2 px-5 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-sm font-bold transition-colors"
                  >
                    <span>Browse Papers to Practice</span>
                    <ArrowRight className="w-4 h-4" />
                  </Link>
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedExam('all');
                      setSelectedPaperId('all');
                      setSelectedSection('all');
                      setSearchQuery('');
                    }}
                    className="inline-flex items-center px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-sm font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
                  >
                    Reset Filters
                  </button>
                )}
              </div>
            ) : (
              <div className="space-y-4">
                {filteredBookmarks.map((item) => (
                  <article
                    key={item.bookmarkId}
                    className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-5 flex flex-col gap-4 shadow-xs"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-xs font-bold uppercase px-2.5 py-0.5 rounded-md bg-blue-100 text-blue-800 dark:bg-blue-950 dark:text-blue-200">
                          {item.examName ?? item.examSlug?.toUpperCase() ?? 'Exam'}
                        </span>
                        <span className="text-xs font-semibold px-2.5 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300">
                          {item.section} • Q{item.questionNumber}
                        </span>
                        <span className="text-xs font-semibold px-2.5 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400">
                          {formatTargetClassLabel(item.targetClass)} • {item.paperYear}
                        </span>
                      </div>
                      <span className="text-xs text-slate-500 dark:text-slate-400">
                        Saved {formatSavedDate(item.bookmarkedAt)}
                      </span>
                    </div>

                    <div className="space-y-1.5">
                      <p className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                        {item.paperTitle}
                      </p>
                      <div className="text-base text-slate-900 dark:text-slate-100 leading-relaxed">
                        <MathText text={item.questionText} />
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-100 dark:border-slate-800">
                      <Link
                        href={item.sourcePath}
                        className="inline-flex items-center space-x-2 px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs sm:text-sm font-bold transition-colors"
                      >
                        <BookOpen className="w-4 h-4" />
                        <span>Open in Practice</span>
                        <ArrowRight className="w-4 h-4" />
                      </Link>

                      <button
                        type="button"
                        onClick={() => void handleRemoveBookmark(item.questionId)}
                        disabled={removingQuestionId === item.questionId}
                        className="inline-flex items-center space-x-1.5 px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-rose-50 hover:text-rose-700 hover:border-rose-200 dark:hover:bg-rose-950/40 dark:hover:text-rose-300 text-xs sm:text-sm font-semibold transition-colors disabled:opacity-60"
                      >
                        <Trash2 className="w-4 h-4" />
                        <span>
                          {removingQuestionId === item.questionId ? 'Removing...' : 'Remove'}
                        </span>
                      </button>
                    </div>
                  </article>
                ))}
              </div>
            )}
          </>
        )}
      </main>
    </div>
  );
}
