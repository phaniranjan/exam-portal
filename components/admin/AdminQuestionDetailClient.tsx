'use client';

import Link from 'next/link';
import { useState } from 'react';
import { AlertTriangle, ArrowLeft, CheckCircle2, GitBranch, KeyRound } from 'lucide-react';
import AdminNavShell from '@/components/admin/AdminNavShell';
import QuestionEditorForm, {
  type QuestionEditorSubmitValues,
} from '@/components/admin/QuestionEditorForm';
import MathText from '@/components/exam/MathText';
import type {
  AdminQuestionDetailDto,
  AdminQuestionVersionDetailDto,
  AdminTaxonomyOverviewDto,
} from '@/src/application/dto/admin';

export interface AdminQuestionDetailClientProps {
  readonly initialDetail: AdminQuestionDetailDto | null;
  readonly taxonomy: AdminTaxonomyOverviewDto | null;
  readonly errorMessage?: string | null;
}

export default function AdminQuestionDetailClient({
  initialDetail,
  taxonomy,
  errorMessage,
}: AdminQuestionDetailClientProps) {
  const [detail, setDetail] = useState<AdminQuestionDetailDto | null>(initialDetail);
  const [editingBase, setEditingBase] = useState<AdminQuestionVersionDetailDto | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: 'success' | 'error'; message: string } | null>(
    null
  );

  const principal = detail?.principal ?? taxonomy?.principal ?? null;
  const roles = principal?.roles ?? [];
  const canAuthor = roles.includes('admin') || roles.includes('content_manager');
  const latestVersionNumber = detail?.versions.reduce(
    (max, item) => (item.version.versionNumber > max ? item.version.versionNumber : max),
    0
  );

  async function refreshDetail() {
    if (!detail) return;
    const res = await fetch(`/api/admin/questions/${encodeURIComponent(detail.questionId)}`, {
      cache: 'no-store',
    });
    if (res.ok) {
      const updated = (await res.json()) as AdminQuestionDetailDto;
      setDetail(updated);
    }
  }

  async function handleCreateNewVersion(values: QuestionEditorSubmitValues) {
    if (!detail || !editingBase) return;
    setSubmitting(true);
    setFeedback(null);

    try {
      const res = await fetch(
        `/api/admin/questions/${encodeURIComponent(detail.questionId)}/versions`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            baseVersionId: editingBase.version.id,
            expectedLatestVersionNumber: latestVersionNumber,
            examId: values.examId,
            targetClass: values.targetClass,
            subjectId: values.subjectId,
            sectionId: values.sectionId,
            topicLabel: values.topicLabel.trim() || null,
            difficulty: values.difficulty,
            originYear: values.originYear.trim() ? Number(values.originYear) : null,
            questionText: values.questionText,
            options: {
              A: values.optionA,
              B: values.optionB,
              C: values.optionC,
              D: values.optionD,
            },
            correctOption: values.correctOption,
            marks: values.marks,
            negativeMarks: values.negativeMarks,
            explanation: values.explanation.trim() || null,
            diagramUrl: values.diagramUrl.trim() || null,
          }),
        }
      );

      const payload = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setFeedback({
          kind: 'error',
          message: payload.error ?? 'Failed to create new version.',
        });
        setSubmitting(false);
        return;
      }

      setEditingBase(null);
      await refreshDetail();
      setFeedback({
        kind: 'success',
        message: 'Created new immutable draft version while preserving prior history.',
      });
    } catch {
      setFeedback({ kind: 'error', message: 'Network error while creating new version.' });
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <AdminNavShell principal={principal} activeTab="question-bank">
      <div className="space-y-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <Link
              href="/admin/question-bank"
              className="mb-2 inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 hover:text-slate-900"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              <span>Back to Question Bank</span>
            </Link>
            <h1 className="text-2xl font-bold tracking-tight text-slate-900">
              Question Version History &amp; Answer Keys
            </h1>
            {detail ? (
              <p className="mt-1 text-xs text-slate-500">
                Logical Question ID: <span className="font-mono">{detail.questionId}</span>
              </p>
            ) : null}
          </div>
        </div>

        {feedback ? (
          <div
            role="status"
            className={`flex items-center gap-2 rounded-xl border px-4 py-3 text-sm ${
              feedback.kind === 'success'
                ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                : 'border-rose-200 bg-rose-50 text-rose-900'
            }`}
          >
            {feedback.kind === 'success' ? (
              <CheckCircle2 className="h-4 w-4 text-emerald-600" />
            ) : (
              <AlertTriangle className="h-4 w-4 text-rose-600" />
            )}
            <span>{feedback.message}</span>
          </div>
        ) : null}

        {errorMessage || !detail ? (
          <div
            role="alert"
            className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900"
          >
            {errorMessage ?? 'Question detail unavailable.'}
          </div>
        ) : (
          <>
            {editingBase && taxonomy ? (
              <section aria-label="Create New Question Version" className="space-y-3">
                <h2 className="text-lg font-semibold text-slate-900">
                  Create New Version (branching from v{editingBase.version.versionNumber})
                </h2>
                <QuestionEditorForm
                  taxonomy={taxonomy}
                  initialValues={{
                    examId: editingBase.version.examId,
                    targetClass: editingBase.version.targetClass,
                    subjectId: editingBase.version.subjectId ?? undefined,
                    sectionId: editingBase.version.sectionId ?? undefined,
                    topicLabel: editingBase.version.topicLabel ?? '',
                    difficulty: editingBase.version.difficulty,
                    originYear: editingBase.version.originYear
                      ? String(editingBase.version.originYear)
                      : '',
                    questionText: editingBase.version.questionText,
                    optionA: editingBase.version.options.A ?? '',
                    optionB: editingBase.version.options.B ?? '',
                    optionC: editingBase.version.options.C ?? '',
                    optionD: editingBase.version.options.D ?? '',
                    correctOption: (editingBase.answerKey.correctOption as 'A' | 'B' | 'C' | 'D') ?? 'A',
                    marks: editingBase.answerKey.marks,
                    negativeMarks: editingBase.answerKey.negativeMarks,
                    explanation: editingBase.answerKey.explanation ?? '',
                    diagramUrl: editingBase.version.diagramUrl ?? '',
                  }}
                  submitLabel={`Save New Draft Version (v${(latestVersionNumber ?? 0) + 1})`}
                  submitting={submitting}
                  onSubmit={handleCreateNewVersion}
                  onCancel={() => setEditingBase(null)}
                />
              </section>
            ) : null}

            <section aria-label="Version History" className="space-y-4">
              {detail.versions.map((entry) => {
                const { version, answerKey } = entry;
                const canBranchNewVersion =
                  canAuthor &&
                  version.lifecycleStatus !== 'in_review' &&
                  version.lifecycleStatus !== 'retired';

                return (
                  <article
                    key={version.id}
                    className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="rounded bg-slate-900 px-2 py-0.5 text-xs font-bold text-white">
                          v{version.versionNumber}
                        </span>
                        <span className="rounded-full border border-slate-300 bg-slate-100 px-2.5 py-0.5 text-xs font-semibold text-slate-800">
                          {version.lifecycleStatus}
                        </span>
                        <span className="text-xs text-slate-600">
                          {version.examName ?? 'Exam'} • Class {version.targetClass} •{' '}
                          {version.subjectName ?? version.sectionName} • {version.sectionName}
                        </span>
                      </div>

                      {canBranchNewVersion ? (
                        <button
                          type="button"
                          onClick={() => setEditingBase(entry)}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-800 hover:bg-slate-50"
                        >
                          <GitBranch className="h-3.5 w-3.5" />
                          <span>Create New Version</span>
                        </button>
                      ) : null}
                    </div>

                    <div className="mt-4 space-y-3">
                      <div className="text-sm leading-relaxed text-slate-900">
                        <MathText text={version.questionText} />
                      </div>

                      <div className="grid gap-2 sm:grid-cols-2">
                        {Object.entries(version.options).map(([key, val]) => {
                          const isKey = key === answerKey.correctOption;
                          return (
                            <div
                              key={key}
                              className={`rounded-lg border px-3 py-2 text-xs ${
                                isKey
                                  ? 'border-emerald-300 bg-emerald-50 font-semibold text-emerald-950'
                                  : 'border-slate-200 bg-slate-50 text-slate-800'
                              }`}
                            >
                              <span className="mr-2 font-bold">{key}.</span>
                              <MathText text={val} />
                            </div>
                          );
                        })}
                      </div>

                      <div className="rounded-lg border border-emerald-200 bg-emerald-50/70 p-3 text-xs text-emerald-950">
                        <div className="flex flex-wrap items-center gap-3 font-semibold">
                          <span className="inline-flex items-center gap-1">
                            <KeyRound className="h-3.5 w-3.5 text-emerald-700" />
                            Verified Key: Option {answerKey.correctOption}
                          </span>
                          <span>Marks: +{answerKey.marks}</span>
                          <span>Negative: -{answerKey.negativeMarks}</span>
                          <span>
                            Key Revision: #{answerKey.revisionNumber} (
                            {answerKey.isCurrent ? 'active live key' : 'non-current'})
                          </span>
                        </div>
                        {answerKey.explanation ? (
                          <div className="mt-2 text-emerald-900">
                            <span className="font-semibold">Explanation: </span>
                            <MathText text={answerKey.explanation} />
                          </div>
                        ) : null}
                      </div>
                    </div>
                  </article>
                );
              })}
            </section>
          </>
        )}
      </div>
    </AdminNavShell>
  );
}
