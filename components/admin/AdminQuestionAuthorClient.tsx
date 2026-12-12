'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { AlertTriangle, ArrowLeft } from 'lucide-react';
import AdminNavShell from '@/components/admin/AdminNavShell';
import QuestionEditorForm, {
  type QuestionEditorSubmitValues,
} from '@/components/admin/QuestionEditorForm';
import type {
  AdminQuestionVersionDetailDto,
  AdminTaxonomyOverviewDto,
} from '@/src/application/dto/admin';

export interface AdminQuestionAuthorClientProps {
  readonly taxonomy: AdminTaxonomyOverviewDto | null;
  readonly errorMessage?: string | null;
}

export default function AdminQuestionAuthorClient({
  taxonomy,
  errorMessage,
}: AdminQuestionAuthorClientProps) {
  const router = useRouter();
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const principal = taxonomy?.principal ?? null;

  async function handleCreateQuestion(values: QuestionEditorSubmitValues) {
    setSubmitting(true);
    setSubmitError(null);

    try {
      const res = await fetch('/api/admin/questions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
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
      });
      const payload = (await res.json().catch(() => ({}))) as
        | AdminQuestionVersionDetailDto
        | { error?: string };

      if (!res.ok || !('version' in payload)) {
        setSubmitError(
          ('error' in payload && payload.error) || 'Unable to save new question.'
        );
        setSubmitting(false);
        return;
      }

      router.push(`/admin/questions/${encodeURIComponent(payload.version.questionId)}`);
      router.refresh();
    } catch {
      setSubmitError('Network error while saving question.');
      setSubmitting(false);
    }
  }

  return (
    <AdminNavShell principal={principal} activeTab="question-bank">
      <div className="space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <Link
              href="/admin/question-bank"
              className="mb-2 inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 hover:text-slate-900"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              <span>Back to Question Bank</span>
            </Link>
            <h1 className="text-2xl font-bold tracking-tight text-slate-900">
              Author New Question
            </h1>
            <p className="mt-1 text-sm text-slate-600">
              Creates version 1 in draft status alongside a protected versioned answer key.
            </p>
          </div>
        </div>

        {submitError || errorMessage ? (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-900"
          >
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
            <span>{submitError ?? errorMessage}</span>
          </div>
        ) : null}

        {taxonomy ? (
          <QuestionEditorForm
            taxonomy={taxonomy}
            submitLabel="Create Draft Question (v1)"
            submitting={submitting}
            onSubmit={handleCreateQuestion}
          />
        ) : null}
      </div>
    </AdminNavShell>
  );
}
