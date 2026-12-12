'use client';

import { useState } from 'react';
import { AlertTriangle, CheckCircle2, Layers, Plus } from 'lucide-react';
import AdminNavShell from '@/components/admin/AdminNavShell';
import type { AdminTaxonomyOverviewDto } from '@/src/application/dto/admin';

export interface AdminTaxonomyClientProps {
  readonly initialTaxonomy: AdminTaxonomyOverviewDto | null;
  readonly errorMessage?: string | null;
}

export default function AdminTaxonomyClient({
  initialTaxonomy,
  errorMessage,
}: AdminTaxonomyClientProps) {
  const [taxonomy, setTaxonomy] = useState<AdminTaxonomyOverviewDto | null>(initialTaxonomy);
  const [feedback, setFeedback] = useState<{ kind: 'success' | 'error'; message: string } | null>(
    null
  );
  const [busyKey, setBusyKey] = useState<string | null>(null);

  const [newExamSlug, setNewExamSlug] = useState('');
  const [newExamName, setNewExamName] = useState('');
  const [newExamClass6, setNewExamClass6] = useState(true);
  const [newExamClass9, setNewExamClass9] = useState(true);

  const [newSubjectExamId, setNewSubjectExamId] = useState(
    initialTaxonomy?.exams[0]?.id ?? ''
  );
  const [newSubjectClass, setNewSubjectClass] = useState<6 | 9>(6);
  const [newSubjectSlug, setNewSubjectSlug] = useState('');
  const [newSubjectName, setNewSubjectName] = useState('');

  const [newSectionExamId, setNewSectionExamId] = useState(
    initialTaxonomy?.exams[0]?.id ?? ''
  );
  const [newSectionClass, setNewSectionClass] = useState<6 | 9>(6);
  const [newSectionSubjectId, setNewSectionSubjectId] = useState('');
  const [newSectionSlug, setNewSectionSlug] = useState('');
  const [newSectionName, setNewSectionName] = useState('');
  const [newSectionCount, setNewSectionCount] = useState(25);
  const [newSectionMarks, setNewSectionMarks] = useState(2);

  const principal = taxonomy?.principal ?? null;
  const roles = principal?.roles ?? [];
  const canManageExams = roles.includes('admin');
  const canManageTaxonomy = roles.includes('admin') || roles.includes('content_manager');

  async function refreshTaxonomy() {
    const res = await fetch('/api/admin/taxonomy', { cache: 'no-store' });
    if (res.ok) {
      const updated = (await res.json()) as AdminTaxonomyOverviewDto;
      setTaxonomy(updated);
    }
  }

  async function handleCreateExam(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFeedback(null);
    setBusyKey('create-exam');

    const targetClasses = [
      ...(newExamClass6 ? [6] : []),
      ...(newExamClass9 ? [9] : []),
    ];

    try {
      const res = await fetch('/api/admin/exams', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          slug: newExamSlug,
          name: newExamName,
          targetClasses,
        }),
      });
      const payload = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setFeedback({ kind: 'error', message: payload.error ?? 'Failed to create exam.' });
        return;
      }
      setNewExamSlug('');
      setNewExamName('');
      await refreshTaxonomy();
      setFeedback({ kind: 'success', message: 'Exam created successfully.' });
    } catch {
      setFeedback({ kind: 'error', message: 'Network error while creating exam.' });
    } finally {
      setBusyKey(null);
    }
  }

  async function handleToggleExamClass(examId: string, currentClasses: readonly number[], cls: 6 | 9) {
    setFeedback(null);
    setBusyKey(`exam-${examId}`);
    const exists = currentClasses.includes(cls);
    const nextClasses = exists
      ? currentClasses.filter((c) => c !== cls)
      : [...currentClasses, cls].sort((a, b) => a - b);

    try {
      const res = await fetch(`/api/admin/exams/${encodeURIComponent(examId)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ targetClasses: nextClasses }),
      });
      const payload = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setFeedback({ kind: 'error', message: payload.error ?? 'Failed to update target classes.' });
        return;
      }
      await refreshTaxonomy();
      setFeedback({ kind: 'success', message: 'Exam target classes updated.' });
    } catch {
      setFeedback({ kind: 'error', message: 'Network error updating exam.' });
    } finally {
      setBusyKey(null);
    }
  }

  async function handleCreateSubject(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFeedback(null);
    setBusyKey('create-subject');

    try {
      const res = await fetch('/api/admin/subjects', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          examId: newSubjectExamId,
          targetClass: newSubjectClass,
          slug: newSubjectSlug,
          name: newSubjectName,
          displayOrder: (taxonomy?.subjects.length ?? 0) + 1,
        }),
      });
      const payload = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setFeedback({ kind: 'error', message: payload.error ?? 'Failed to create subject.' });
        return;
      }
      setNewSubjectSlug('');
      setNewSubjectName('');
      await refreshTaxonomy();
      setFeedback({ kind: 'success', message: 'Subject added successfully.' });
    } catch {
      setFeedback({ kind: 'error', message: 'Network error while creating subject.' });
    } finally {
      setBusyKey(null);
    }
  }

  async function handleToggleSubjectActive(subjectId: string, nextActive: boolean) {
    setFeedback(null);
    setBusyKey(`subject-${subjectId}`);
    try {
      const res = await fetch(`/api/admin/subjects/${encodeURIComponent(subjectId)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ isActive: nextActive }),
      });
      const payload = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setFeedback({ kind: 'error', message: payload.error ?? 'Failed to update subject.' });
        return;
      }
      await refreshTaxonomy();
      setFeedback({ kind: 'success', message: 'Subject status updated.' });
    } catch {
      setFeedback({ kind: 'error', message: 'Network error updating subject.' });
    } finally {
      setBusyKey(null);
    }
  }

  async function handleCreateSection(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFeedback(null);
    setBusyKey('create-section');
    try {
      const res = await fetch('/api/admin/sections', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          examId: newSectionExamId,
          targetClass: newSectionClass,
          subjectId: newSectionSubjectId || null,
          slug: newSectionSlug,
          name: newSectionName,
          displayOrder: (taxonomy?.sections.length ?? 0) + 1,
          defaultQuestionCount: newSectionCount,
          defaultMarksPerQuestion: newSectionMarks,
        }),
      });
      const payload = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setFeedback({ kind: 'error', message: payload.error ?? 'Failed to create section.' });
        return;
      }
      setNewSectionSlug('');
      setNewSectionName('');
      await refreshTaxonomy();
      setFeedback({ kind: 'success', message: 'Exam section created successfully.' });
    } catch {
      setFeedback({ kind: 'error', message: 'Network error while creating section.' });
    } finally {
      setBusyKey(null);
    }
  }

  async function handleToggleSectionActive(sectionId: string, nextActive: boolean) {
    setFeedback(null);
    setBusyKey(`section-${sectionId}`);
    try {
      const res = await fetch(`/api/admin/sections/${encodeURIComponent(sectionId)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ isActive: nextActive }),
      });
      const payload = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setFeedback({ kind: 'error', message: payload.error ?? 'Failed to update section.' });
        return;
      }
      await refreshTaxonomy();
      setFeedback({ kind: 'success', message: 'Exam section status updated.' });
    } catch {
      setFeedback({ kind: 'error', message: 'Network error updating section.' });
    } finally {
      setBusyKey(null);
    }
  }

  const examNameById = new Map((taxonomy?.exams ?? []).map((e) => [e.id, e.name]));

  return (
    <AdminNavShell principal={principal} activeTab="taxonomy">
      <div className="space-y-8">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-slate-900">
              Exam, Class, Subject &amp; Section Management
            </h1>
            <p className="mt-1 text-sm text-slate-600">
              Configure supported examinations, target classes (Class 6 &amp; Class 9), subjects, and
              paper sections.
            </p>
          </div>
          {!canManageTaxonomy && principal ? (
            <span className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700">
              Read-only view (Reviewer role)
            </span>
          ) : null}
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

        {errorMessage || !taxonomy ? (
          <div
            role="alert"
            className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900"
          >
            {errorMessage ?? 'Taxonomy data is currently unavailable.'}
          </div>
        ) : (
          <>
            <section aria-label="Examinations" className="rounded-xl border border-slate-200 bg-white p-6">
              <div className="mb-4 flex items-center gap-2">
                <Layers className="h-5 w-5 text-slate-500" />
                <h2 className="text-lg font-semibold text-slate-900">Examinations</h2>
              </div>

              <div className="grid gap-4 md:grid-cols-2">
                {taxonomy.exams.map((exam) => (
                  <div
                    key={exam.id}
                    className="flex items-center justify-between rounded-lg border border-slate-200 p-4"
                  >
                    <div>
                      <div className="font-semibold text-slate-900">{exam.name}</div>
                      <div className="text-xs text-slate-500">
                        Slug: <span className="font-mono">{exam.slug}</span> • Classes:{' '}
                        {exam.targetClasses.map((c) => `Class ${c}`).join(', ')}
                      </div>
                    </div>
                    {canManageExams ? (
                      <div className="flex gap-2">
                        {([6, 9] as const).map((cls) => {
                          const active = exam.targetClasses.includes(cls);
                          return (
                            <button
                              key={cls}
                              type="button"
                              disabled={busyKey === `exam-${exam.id}`}
                              onClick={() => handleToggleExamClass(exam.id, exam.targetClasses, cls)}
                              className={`rounded-md px-2.5 py-1 text-xs font-medium ${
                                active
                                  ? 'bg-slate-900 text-white'
                                  : 'border border-slate-300 bg-white text-slate-600'
                              }`}
                            >
                              Class {cls}
                            </button>
                          );
                        })}
                      </div>
                    ) : null}
                  </div>
                ))}
              </div>

              {canManageExams ? (
                <form
                  onSubmit={handleCreateExam}
                  className="mt-5 grid gap-3 border-t border-slate-100 pt-4 sm:grid-cols-4"
                >
                  <input
                    type="text"
                    required
                    value={newExamSlug}
                    onChange={(e) => setNewExamSlug(e.target.value)}
                    placeholder="Slug (e.g. jnvst)"
                    className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                  <input
                    type="text"
                    required
                    value={newExamName}
                    onChange={(e) => setNewExamName(e.target.value)}
                    placeholder="Exam display name"
                    className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                  <div className="flex items-center gap-4 text-sm text-slate-700">
                    <label className="inline-flex items-center gap-1.5">
                      <input
                        type="checkbox"
                        checked={newExamClass6}
                        onChange={(e) => setNewExamClass6(e.target.checked)}
                      />
                      <span>Class 6</span>
                    </label>
                    <label className="inline-flex items-center gap-1.5">
                      <input
                        type="checkbox"
                        checked={newExamClass9}
                        onChange={(e) => setNewExamClass9(e.target.checked)}
                      />
                      <span>Class 9</span>
                    </label>
                  </div>
                  <button
                    type="submit"
                    disabled={busyKey === 'create-exam'}
                    className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
                  >
                    <Plus className="h-4 w-4" />
                    <span>Add Exam</span>
                  </button>
                </form>
              ) : null}
            </section>

            <section aria-label="Subjects" className="rounded-xl border border-slate-200 bg-white p-6">
              <h2 className="mb-4 text-lg font-semibold text-slate-900">Subjects</h2>
              <div className="overflow-x-auto">
                <table className="min-w-full divide-y divide-slate-200 text-sm">
                  <thead className="bg-slate-50 text-left text-xs font-semibold uppercase text-slate-500">
                    <tr>
                      <th className="px-4 py-2.5">Subject</th>
                      <th className="px-4 py-2.5">Exam</th>
                      <th className="px-4 py-2.5">Class</th>
                      <th className="px-4 py-2.5">Status</th>
                      {canManageTaxonomy ? <th className="px-4 py-2.5">Action</th> : null}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {taxonomy.subjects.map((subj) => (
                      <tr key={subj.id}>
                        <td className="px-4 py-2.5 font-medium text-slate-900">
                          {subj.name}{' '}
                          <span className="font-mono text-xs text-slate-400">({subj.slug})</span>
                        </td>
                        <td className="px-4 py-2.5 text-slate-600">
                          {examNameById.get(subj.examId) ?? subj.examId}
                        </td>
                        <td className="px-4 py-2.5 text-slate-600">Class {subj.targetClass}</td>
                        <td className="px-4 py-2.5">
                          <span
                            className={`rounded-full px-2 py-0.5 text-xs font-medium ${
                              subj.isActive
                                ? 'bg-emerald-100 text-emerald-800'
                                : 'bg-slate-100 text-slate-600'
                            }`}
                          >
                            {subj.isActive ? 'Active' : 'Inactive'}
                          </span>
                        </td>
                        {canManageTaxonomy ? (
                          <td className="px-4 py-2.5">
                            <button
                              type="button"
                              disabled={busyKey === `subject-${subj.id}`}
                              onClick={() => handleToggleSubjectActive(subj.id, !subj.isActive)}
                              className="rounded border border-slate-300 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
                            >
                              {subj.isActive ? 'Deactivate' : 'Activate'}
                            </button>
                          </td>
                        ) : null}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {canManageTaxonomy ? (
                <form
                  onSubmit={handleCreateSubject}
                  className="mt-5 grid gap-3 border-t border-slate-100 pt-4 sm:grid-cols-5"
                >
                  <select
                    value={newSubjectExamId}
                    onChange={(e) => setNewSubjectExamId(e.target.value)}
                    className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  >
                    {taxonomy.exams.map((e) => (
                      <option key={e.id} value={e.id}>
                        {e.name}
                      </option>
                    ))}
                  </select>
                  <select
                    value={newSubjectClass}
                    onChange={(e) => setNewSubjectClass(Number(e.target.value) === 9 ? 9 : 6)}
                    className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  >
                    <option value={6}>Class 6</option>
                    <option value={9}>Class 9</option>
                  </select>
                  <input
                    type="text"
                    required
                    value={newSubjectSlug}
                    onChange={(e) => setNewSubjectSlug(e.target.value)}
                    placeholder="Subject slug"
                    className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                  <input
                    type="text"
                    required
                    value={newSubjectName}
                    onChange={(e) => setNewSubjectName(e.target.value)}
                    placeholder="Subject name"
                    className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                  <button
                    type="submit"
                    disabled={busyKey === 'create-subject'}
                    className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
                  >
                    <Plus className="h-4 w-4" />
                    <span>Add Subject</span>
                  </button>
                </form>
              ) : null}
            </section>

            <section aria-label="Exam Sections" className="rounded-xl border border-slate-200 bg-white p-6">
              <h2 className="mb-4 text-lg font-semibold text-slate-900">Exam Sections</h2>
              <div className="overflow-x-auto">
                <table className="min-w-full divide-y divide-slate-200 text-sm">
                  <thead className="bg-slate-50 text-left text-xs font-semibold uppercase text-slate-500">
                    <tr>
                      <th className="px-4 py-2.5">Section</th>
                      <th className="px-4 py-2.5">Exam</th>
                      <th className="px-4 py-2.5">Class</th>
                      <th className="px-4 py-2.5">Blueprint Defaults</th>
                      <th className="px-4 py-2.5">Status</th>
                      {canManageTaxonomy ? <th className="px-4 py-2.5">Action</th> : null}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {taxonomy.sections.map((sec) => (
                      <tr key={sec.id}>
                        <td className="px-4 py-2.5 font-medium text-slate-900">
                          {sec.name}{' '}
                          <span className="font-mono text-xs text-slate-400">({sec.slug})</span>
                        </td>
                        <td className="px-4 py-2.5 text-slate-600">
                          {examNameById.get(sec.examId) ?? sec.examId}
                        </td>
                        <td className="px-4 py-2.5 text-slate-600">Class {sec.targetClass}</td>
                        <td className="px-4 py-2.5 text-slate-600">
                          {sec.defaultQuestionCount} Qs × {sec.defaultMarksPerQuestion} marks
                        </td>
                        <td className="px-4 py-2.5">
                          <span
                            className={`rounded-full px-2 py-0.5 text-xs font-medium ${
                              sec.isActive
                                ? 'bg-emerald-100 text-emerald-800'
                                : 'bg-slate-100 text-slate-600'
                            }`}
                          >
                            {sec.isActive ? 'Active' : 'Inactive'}
                          </span>
                        </td>
                        {canManageTaxonomy ? (
                          <td className="px-4 py-2.5">
                            <button
                              type="button"
                              disabled={busyKey === `section-${sec.id}`}
                              onClick={() => handleToggleSectionActive(sec.id, !sec.isActive)}
                              className="rounded border border-slate-300 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
                            >
                              {sec.isActive ? 'Deactivate' : 'Activate'}
                            </button>
                          </td>
                        ) : null}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {canManageTaxonomy ? (
                <form
                  onSubmit={handleCreateSection}
                  className="mt-5 grid gap-3 border-t border-slate-100 pt-4 sm:grid-cols-4"
                >
                  <select
                    value={newSectionExamId}
                    onChange={(e) => setNewSectionExamId(e.target.value)}
                    className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  >
                    {taxonomy.exams.map((e) => (
                      <option key={e.id} value={e.id}>
                        {e.name}
                      </option>
                    ))}
                  </select>
                  <select
                    value={newSectionClass}
                    onChange={(e) => setNewSectionClass(Number(e.target.value) === 9 ? 9 : 6)}
                    className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  >
                    <option value={6}>Class 6</option>
                    <option value={9}>Class 9</option>
                  </select>
                  <select
                    value={newSectionSubjectId}
                    onChange={(e) => setNewSectionSubjectId(e.target.value)}
                    className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  >
                    <option value="">No linked subject</option>
                    {taxonomy.subjects
                      .filter(
                        (s) => s.examId === newSectionExamId && s.targetClass === newSectionClass
                      )
                      .map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name}
                        </option>
                      ))}
                  </select>
                  <input
                    type="text"
                    required
                    value={newSectionSlug}
                    onChange={(e) => setNewSectionSlug(e.target.value)}
                    placeholder="Section slug"
                    className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                  <input
                    type="text"
                    required
                    value={newSectionName}
                    onChange={(e) => setNewSectionName(e.target.value)}
                    placeholder="Section display name"
                    className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                  <input
                    type="number"
                    min={1}
                    max={200}
                    value={newSectionCount}
                    onChange={(e) => setNewSectionCount(Number(e.target.value) || 25)}
                    placeholder="Default questions"
                    className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                  <input
                    type="number"
                    min={0.5}
                    step={0.5}
                    max={20}
                    value={newSectionMarks}
                    onChange={(e) => setNewSectionMarks(Number(e.target.value) || 2)}
                    placeholder="Marks / question"
                    className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                  <button
                    type="submit"
                    disabled={busyKey === 'create-section'}
                    className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
                  >
                    <Plus className="h-4 w-4" />
                    <span>Add Section</span>
                  </button>
                </form>
              ) : null}
            </section>
          </>
        )}
      </div>
    </AdminNavShell>
  );
}
