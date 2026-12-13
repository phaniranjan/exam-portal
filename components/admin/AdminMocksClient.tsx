'use client';

import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Eye,
  Plus,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Trash2,
} from 'lucide-react';
import AdminNavShell from '@/components/admin/AdminNavShell';
import type {
  AdminGeneratedMockDetailDto,
  AdminMockOverviewDto,
  AdminMockPreviewDto,
  AdminTaxonomyOverviewDto,
} from '@/src/application/dto/admin';
import type { PaperLifecycleStatus } from '@/src/domain/admin';
import type {
  GeneratedMockPaperRecord,
  MockBlueprintRecord,
  MockGenerationShortfallDiagnostics,
  MockPaperLifecycleAction,
} from '@/src/domain/admin/mocks';

export interface AdminMocksClientProps {
  readonly initialOverview: AdminMockOverviewDto | null;
  readonly taxonomy: AdminTaxonomyOverviewDto | null;
  readonly errorMessage?: string | null;
}

interface EditableSectionRow {
  sectionId: string | null;
  sectionName: string;
  subjectId: string | null;
  questionCount: number;
  topicSpec: string;
}

function statusBadgeTone(status: PaperLifecycleStatus): string {
  switch (status) {
    case 'published':
      return 'border-emerald-200 bg-emerald-50 text-emerald-800';
    case 'approved':
      return 'border-sky-200 bg-sky-50 text-sky-800';
    case 'in_review':
      return 'border-amber-200 bg-amber-50 text-amber-800';
    case 'rejected':
      return 'border-rose-200 bg-rose-50 text-rose-800';
    case 'archived':
      return 'border-zinc-200 bg-zinc-100 text-zinc-700';
    default:
      return 'border-slate-200 bg-slate-50 text-slate-700';
  }
}

function parseTopicSpec(raw: string): { topicLabel: string; questionCount: number }[] {
  const trimmed = raw.trim();
  if (!trimmed) return [];
  return trimmed
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean)
    .map((entry) => {
      const colonIdx = entry.lastIndexOf(':');
      if (colonIdx <= 0) {
        return { topicLabel: entry, questionCount: 0 };
      }
      const topicLabel = entry.slice(0, colonIdx).trim();
      const count = Number(entry.slice(colonIdx + 1).trim());
      return {
        topicLabel,
        questionCount: Number.isFinite(count) ? count : 0,
      };
    })
    .filter((t) => t.topicLabel.length > 0 && t.questionCount > 0);
}

function formatTopicSpec(
  topics: readonly { readonly topicLabel: string; readonly questionCount: number }[]
): string {
  return topics.map((t) => `${t.topicLabel}:${t.questionCount}`).join(', ');
}

export default function AdminMocksClient({
  initialOverview,
  taxonomy,
  errorMessage,
}: AdminMocksClientProps) {
  const [overview, setOverview] = useState<AdminMockOverviewDto | null>(initialOverview);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [bannerError, setBannerError] = useState<string | null>(errorMessage ?? null);
  const [bannerSuccess, setBannerSuccess] = useState<string | null>(null);

  const exams = taxonomy?.exams ?? [];
  const defaultExam = exams[0] ?? null;

  // Blueprint editor state
  const [editingBlueprintId, setEditingBlueprintId] = useState<string | null>(null);
  const [examId, setExamId] = useState<string>(defaultExam?.id ?? '');
  const [targetClass, setTargetClass] = useState<number>(
    defaultExam?.targetClasses[0] ?? 6
  );
  const [bpTitle, setBpTitle] = useState<string>('');
  const [bpDescription, setBpDescription] = useState<string>('');
  const [bpDurationMinutes, setBpDurationMinutes] = useState<number>(150);
  const [bpMarksPerQuestion, setBpMarksPerQuestion] = useState<number>(2);
  const [bpNegativeEnabled, setBpNegativeEnabled] = useState<boolean>(false);
  const [bpNegativeMarks, setBpNegativeMarks] = useState<number>(0);
  const [bpLanguage, setBpLanguage] = useState<'en' | 'hi' | 'bilingual_en_hi'>('en');
  const [bpShuffleQuestions, setBpShuffleQuestions] = useState<boolean>(true);
  const [bpShuffleOptions, setBpShuffleOptions] = useState<boolean>(true);
  const [bpRecentLimit, setBpRecentLimit] = useState<number>(3);
  const [bpStrictRecency, setBpStrictRecency] = useState<boolean>(false);
  const [bpCrossPool, setBpCrossPool] = useState<boolean>(false);
  const [easyCount, setEasyCount] = useState<number>(10);
  const [mediumCount, setMediumCount] = useState<number>(10);
  const [difficultCount, setDifficultCount] = useState<number>(5);
  const [sectionsRows, setSectionsRows] = useState<EditableSectionRow[]>([
    {
      sectionId: null,
      sectionName: 'Mathematics',
      subjectId: null,
      questionCount: 25,
      topicSpec: '',
    },
  ]);

  // Selection, preview, generation & detail state
  const [selectedBlueprintId, setSelectedBlueprintId] = useState<string>(
    initialOverview?.blueprints[0]?.id ?? ''
  );
  const [genTitle, setGenTitle] = useState<string>('');
  const [genYear, setGenYear] = useState<string>(String(new Date().getUTCFullYear()));
  const [genSeed, setGenSeed] = useState<string>('');
  const [previewData, setPreviewData] = useState<AdminMockPreviewDto | null>(null);
  const [shortfallDiagnostics, setShortfallDiagnostics] =
    useState<MockGenerationShortfallDiagnostics | null>(null);
  const [selectedDetail, setSelectedDetail] = useState<AdminGeneratedMockDetailDto | null>(
    null
  );
  const [reviewNotes, setReviewNotes] = useState<string>('');

  const matchingTaxonomySections = useMemo(() => {
    if (!taxonomy) return [];
    return taxonomy.sections.filter(
      (sec) => sec.examId === examId && sec.targetClass === targetClass && sec.isActive
    );
  }, [taxonomy, examId, targetClass]);

  const totalSectionQuestions = useMemo(
    () => sectionsRows.reduce((acc, row) => acc + (Number(row.questionCount) || 0), 0),
    [sectionsRows]
  );

  const totalDifficultyQuestions =
    (Number(easyCount) || 0) + (Number(mediumCount) || 0) + (Number(difficultCount) || 0);

  async function refreshOverview() {
    const res = await fetch('/api/admin/mocks', { cache: 'no-store' });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error ?? 'Failed to refresh mock generator overview.');
    }
    setOverview(data as AdminMockOverviewDto);
  }

  function loadBlueprintIntoEditor(bp: MockBlueprintRecord) {
    setEditingBlueprintId(bp.id);
    setExamId(bp.examId);
    setTargetClass(bp.targetClass);
    setBpTitle(bp.title);
    setBpDescription(bp.description ?? '');
    setBpDurationMinutes(bp.durationMinutes);
    setBpMarksPerQuestion(bp.marksPerQuestion);
    setBpNegativeEnabled(bp.negativeMarkingEnabled);
    setBpNegativeMarks(bp.negativeMarksPerQuestion);
    setBpLanguage(bp.languageCode);
    setBpShuffleQuestions(bp.shuffleQuestions);
    setBpShuffleOptions(bp.shuffleOptions);
    setBpRecentLimit(bp.recentExclusionLimit);
    setBpStrictRecency(bp.strictRecencyExclusion);
    setBpCrossPool(bp.allowCrossPoolOverride);
    setEasyCount(bp.difficultyDistribution.easy);
    setMediumCount(bp.difficultyDistribution.medium);
    setDifficultCount(bp.difficultyDistribution.difficult);
    setSectionsRows(
      bp.sectionsConfig.map((sec) => ({
        sectionId: sec.sectionId,
        sectionName: sec.sectionName,
        subjectId: sec.subjectId,
        questionCount: sec.questionCount,
        topicSpec: formatTopicSpec(sec.topicDistribution),
      }))
    );
    setSelectedBlueprintId(bp.id);
    setBannerSuccess(null);
    setBannerError(null);
  }

  function loadTaxonomySectionsIntoForm() {
    if (matchingTaxonomySections.length === 0) return;
    setSectionsRows(
      matchingTaxonomySections.map((sec) => ({
        sectionId: sec.id,
        sectionName: sec.name,
        subjectId: sec.subjectId,
        questionCount: sec.defaultQuestionCount,
        topicSpec: '',
      }))
    );
  }

  async function handleSaveBlueprint(e: React.FormEvent) {
    e.preventDefault();
    setBusyAction('save_blueprint');
    setBannerError(null);
    setBannerSuccess(null);

    try {
      const res = await fetch('/api/admin/mocks/blueprints', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          blueprintId: editingBlueprintId,
          examId,
          targetClass,
          title: bpTitle,
          description: bpDescription || null,
          status: 'active',
          totalQuestions: totalSectionQuestions,
          durationMinutes: bpDurationMinutes,
          marksPerQuestion: bpMarksPerQuestion,
          negativeMarkingEnabled: bpNegativeEnabled,
          negativeMarksPerQuestion: bpNegativeEnabled ? bpNegativeMarks : 0,
          languageCode: bpLanguage,
          shuffleQuestions: bpShuffleQuestions,
          shuffleOptions: bpShuffleOptions,
          recentExclusionLimit: bpRecentLimit,
          strictRecencyExclusion: bpStrictRecency,
          allowCrossPoolOverride: bpCrossPool,
          sectionsConfig: sectionsRows.map((row) => ({
            sectionId: row.sectionId,
            sectionName: row.sectionName,
            subjectId: row.subjectId,
            questionCount: Number(row.questionCount),
            topicDistribution: parseTopicSpec(row.topicSpec),
          })),
          difficultyDistribution: {
            easy: Number(easyCount),
            medium: Number(mediumCount),
            difficult: Number(difficultCount),
          },
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error ?? 'Failed to save mock blueprint.');
      }
      await refreshOverview();
      if (data.blueprint?.id) {
        setSelectedBlueprintId(data.blueprint.id);
        setEditingBlueprintId(data.blueprint.id);
      }
      setBannerSuccess('Mock blueprint saved cleanly.');
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : 'Unable to save blueprint.');
    } finally {
      setBusyAction(null);
    }
  }

  async function handlePreviewBlueprint() {
    if (!selectedBlueprintId) {
      setBannerError('Select a blueprint before running a preview.');
      return;
    }
    setBusyAction('preview');
    setBannerError(null);
    setBannerSuccess(null);
    setShortfallDiagnostics(null);

    try {
      const res = await fetch('/api/admin/mocks/preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          blueprintId: selectedBlueprintId,
          seed: genSeed.trim() || null,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error ?? 'Unable to preview blueprint selection.');
      }
      const preview = data as AdminMockPreviewDto;
      setPreviewData(preview);
      setShortfallDiagnostics(preview.diagnostics);
      if (preview.ok) {
        setBannerSuccess(
          `Dry-run succeeded: ${preview.selectedQuestionCount}/${preview.requestedQuestionCount} questions selected from ${preview.eligiblePoolCount} eligible published candidates.`
        );
      } else {
        setBannerError(
          `Dry-run detected a question-bank shortfall (${preview.selectedQuestionCount}/${preview.requestedQuestionCount}). Inspect diagnostics below.`
        );
      }
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : 'Failed to preview blueprint.');
    } finally {
      setBusyAction(null);
    }
  }

  async function handleGenerateMock() {
    if (!selectedBlueprintId) {
      setBannerError('Select a blueprint before generating a draft mock.');
      return;
    }
    setBusyAction('generate');
    setBannerError(null);
    setBannerSuccess(null);
    setShortfallDiagnostics(null);

    try {
      const parsedYear = genYear.trim() ? Number(genYear.trim()) : null;
      const res = await fetch('/api/admin/mocks/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          blueprintId: selectedBlueprintId,
          title: genTitle.trim() || null,
          year: parsedYear,
          seed: genSeed.trim() || null,
        }),
      });
      const data = await res.json();
      if (res.status === 422 && data.diagnostics) {
        setShortfallDiagnostics(data.diagnostics as MockGenerationShortfallDiagnostics);
        await refreshOverview();
        throw new Error(data.error ?? 'Blueprint shortfall prevented mock generation.');
      }
      if (!res.ok) {
        throw new Error(data.error ?? 'Unable to generate mock paper.');
      }
      await refreshOverview();
      if (data.paper?.id) {
        await handleOpenDetail(data.paper.id);
      }
      setBannerSuccess(
        `Generated draft mock "${data.paper?.title ?? 'Mock Paper'}". Submit for four-eyes review before publishing.`
      );
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : 'Mock generation failed.');
    } finally {
      setBusyAction(null);
    }
  }

  async function handleOpenDetail(paperId: string) {
    setBusyAction(`detail:${paperId}`);
    setBannerError(null);
    try {
      const res = await fetch(`/api/admin/mocks/${encodeURIComponent(paperId)}`, {
        cache: 'no-store',
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error ?? 'Unable to load generated mock paper detail.');
      }
      setSelectedDetail(data as AdminGeneratedMockDetailDto);
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : 'Unable to inspect generated mock.');
    } finally {
      setBusyAction(null);
    }
  }

  async function handleLifecycleAction(
    paper: GeneratedMockPaperRecord,
    action: MockPaperLifecycleAction
  ) {
    setBusyAction(`lifecycle:${action}`);
    setBannerError(null);
    setBannerSuccess(null);

    try {
      const res = await fetch(`/api/admin/mocks/${encodeURIComponent(paper.id)}/lifecycle`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action,
          reviewNotes: reviewNotes.trim() || null,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error ?? 'Lifecycle transition failed.');
      }
      await Promise.all([refreshOverview(), handleOpenDetail(paper.id)]);
      setReviewNotes('');
      setBannerSuccess(
        `Updated mock paper "${paper.title}" to status "${data.paper?.lifecycleStatus ?? action}".`
      );
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : 'Lifecycle transition failed.');
    } finally {
      setBusyAction(null);
    }
  }

  const principal = overview?.principal ?? null;
  const blueprints = overview?.blueprints ?? [];
  const generatedPapers = overview?.generatedPapers ?? [];
  const recentRuns = overview?.recentRuns ?? [];

  return (
    <AdminNavShell principal={principal} activeTab="mocks">
      <div className="space-y-8">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-slate-900">
              Mock Test Blueprint & Generation Engine
            </h1>
            <p className="mt-1 text-sm text-slate-600">
              Configure AISSEE/JNVST blueprints, run fail-closed eligibility previews, generate
              immutable draft mocks from published bank questions, and enforce four-eyes publication.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void refreshOverview().catch((e) => setBannerError(String(e)))}
            className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
          >
            <RefreshCw className="h-4 w-4" />
            <span>Refresh</span>
          </button>
        </div>

        {bannerError && (
          <div
            role="alert"
            className="flex items-start gap-3 rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-900"
          >
            <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-rose-600" />
            <div>{bannerError}</div>
          </div>
        )}

        {bannerSuccess && (
          <div
            role="status"
            className="flex items-start gap-3 rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-900"
          >
            <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-emerald-600" />
            <div>{bannerSuccess}</div>
          </div>
        )}

        {/* Shortfall Diagnostics Panel */}
        {shortfallDiagnostics && (
          <section className="rounded-xl border border-amber-300 bg-amber-50 p-5 space-y-3">
            <h2 className="text-sm font-bold text-amber-900">
              Question Bank Shortfall Diagnostics ({shortfallDiagnostics.selectedQuestionCount}/
              {shortfallDiagnostics.requestedQuestionCount} selected)
            </h2>
            {shortfallDiagnostics.unsatisfiedConstraints.length > 0 && (
              <ul className="list-disc pl-5 text-xs text-amber-900 space-y-1">
                {shortfallDiagnostics.unsatisfiedConstraints.map((msg, i) => (
                  <li key={i}>{msg}</li>
                ))}
              </ul>
            )}
            <div className="grid gap-3 md:grid-cols-3 text-xs">
              {shortfallDiagnostics.missingBySection.length > 0 && (
                <div className="rounded-lg bg-white p-3 border border-amber-200">
                  <div className="font-semibold text-slate-800 mb-1">Missing by Section</div>
                  {shortfallDiagnostics.missingBySection.map((s) => (
                    <div key={s.bucket} className="text-slate-700">
                      {s.bucket}: {s.available}/{s.requested} (short {s.missing})
                    </div>
                  ))}
                </div>
              )}
              {shortfallDiagnostics.missingByTopic.length > 0 && (
                <div className="rounded-lg bg-white p-3 border border-amber-200">
                  <div className="font-semibold text-slate-800 mb-1">Missing by Topic</div>
                  {shortfallDiagnostics.missingByTopic.map((t) => (
                    <div key={t.bucket} className="text-slate-700">
                      {t.bucket}: {t.available}/{t.requested} (short {t.missing})
                    </div>
                  ))}
                </div>
              )}
              {shortfallDiagnostics.missingByDifficulty.length > 0 && (
                <div className="rounded-lg bg-white p-3 border border-amber-200">
                  <div className="font-semibold text-slate-800 mb-1">Missing by Difficulty</div>
                  {shortfallDiagnostics.missingByDifficulty.map((d) => (
                    <div key={d.bucket} className="text-slate-700">
                      {d.bucket}: {d.available}/{d.requested} (short {d.missing})
                    </div>
                  ))}
                </div>
              )}
            </div>
          </section>
        )}

        {/* Blueprint Builder + Generation Runner */}
        <div className="grid gap-6 lg:grid-cols-2">
          <section className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold text-slate-900">
                {editingBlueprintId ? 'Update Mock Blueprint' : 'Create Mock Blueprint'}
              </h2>
              {editingBlueprintId && (
                <button
                  type="button"
                  onClick={() => {
                    setEditingBlueprintId(null);
                    setBpTitle('');
                  }}
                  className="text-xs font-medium text-blue-600 hover:underline"
                >
                  New Blueprint
                </button>
              )}
            </div>

            <form onSubmit={(e) => void handleSaveBlueprint(e)} className="space-y-4 text-sm">
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="block space-y-1">
                  <span className="text-xs font-medium text-slate-700">Exam</span>
                  <select
                    value={examId}
                    onChange={(e) => setExamId(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  >
                    {exams.map((ex) => (
                      <option key={ex.id} value={ex.id}>
                        {ex.name} ({ex.slug.toUpperCase()})
                      </option>
                    ))}
                  </select>
                </label>

                <label className="block space-y-1">
                  <span className="text-xs font-medium text-slate-700">Target Class</span>
                  <select
                    value={targetClass}
                    onChange={(e) => setTargetClass(Number(e.target.value))}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  >
                    <option value={6}>Class 6</option>
                    <option value={9}>Class 9</option>
                  </select>
                </label>
              </div>

              <label className="block space-y-1">
                <span className="text-xs font-medium text-slate-700">Blueprint Title</span>
                <input
                  type="text"
                  required
                  value={bpTitle}
                  onChange={(e) => setBpTitle(e.target.value)}
                  placeholder="e.g., AISSEE Class 6 Full-Length Mock Blueprint"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </label>

              <div className="grid gap-3 sm:grid-cols-3">
                <label className="block space-y-1">
                  <span className="text-xs font-medium text-slate-700">Duration (mins)</span>
                  <input
                    type="number"
                    min={5}
                    max={360}
                    value={bpDurationMinutes}
                    onChange={(e) => setBpDurationMinutes(Number(e.target.value))}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-xs font-medium text-slate-700">Marks / Q</span>
                  <input
                    type="number"
                    min={0.25}
                    step={0.25}
                    value={bpMarksPerQuestion}
                    onChange={(e) => setBpMarksPerQuestion(Number(e.target.value))}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-xs font-medium text-slate-700">Language</span>
                  <select
                    value={bpLanguage}
                    onChange={(e) =>
                      setBpLanguage(e.target.value as 'en' | 'hi' | 'bilingual_en_hi')
                    }
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  >
                    <option value="en">English Only</option>
                    <option value="hi">Hindi Only</option>
                    <option value="bilingual_en_hi">Bilingual (EN + HI)</option>
                  </select>
                </label>
              </div>

              <div className="grid gap-3 sm:grid-cols-3">
                <label className="block space-y-1">
                  <span className="text-xs font-medium text-slate-700">Easy Qs</span>
                  <input
                    type="number"
                    min={0}
                    value={easyCount}
                    onChange={(e) => setEasyCount(Number(e.target.value))}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-xs font-medium text-slate-700">Medium Qs</span>
                  <input
                    type="number"
                    min={0}
                    value={mediumCount}
                    onChange={(e) => setMediumCount(Number(e.target.value))}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-xs font-medium text-slate-700">Difficult Qs</span>
                  <input
                    type="number"
                    min={0}
                    value={difficultCount}
                    onChange={(e) => setDifficultCount(Number(e.target.value))}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                </label>
              </div>

              <div className="space-y-2 rounded-lg border border-slate-200 bg-slate-50 p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-slate-800">
                    Sections ({totalSectionQuestions} Qs | Difficulty Sum:{' '}
                    {totalDifficultyQuestions})
                  </span>
                  <div className="flex items-center gap-2">
                    {matchingTaxonomySections.length > 0 && (
                      <button
                        type="button"
                        onClick={loadTaxonomySectionsIntoForm}
                        className="text-xs font-medium text-blue-600 hover:underline"
                      >
                        Load Exam Sections
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() =>
                        setSectionsRows((prev) => [
                          ...prev,
                          {
                            sectionId: null,
                            sectionName: '',
                            subjectId: null,
                            questionCount: 5,
                            topicSpec: '',
                          },
                        ])
                      }
                      className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2 py-1 text-xs font-medium text-slate-700"
                    >
                      <Plus className="h-3 w-3" /> Add Section
                    </button>
                  </div>
                </div>

                {sectionsRows.map((row, idx) => (
                  <div key={idx} className="grid gap-2 sm:grid-cols-12 items-center">
                    <input
                      type="text"
                      required
                      value={row.sectionName}
                      onChange={(e) =>
                        setSectionsRows((prev) =>
                          prev.map((item, i) =>
                            i === idx ? { ...item, sectionName: e.target.value } : item
                          )
                        )
                      }
                      placeholder="Section Name"
                      className="sm:col-span-4 rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                    />
                    <input
                      type="number"
                      min={1}
                      required
                      value={row.questionCount}
                      onChange={(e) =>
                        setSectionsRows((prev) =>
                          prev.map((item, i) =>
                            i === idx
                              ? { ...item, questionCount: Number(e.target.value) }
                              : item
                          )
                        )
                      }
                      placeholder="Count"
                      className="sm:col-span-2 rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                    />
                    <input
                      type="text"
                      value={row.topicSpec}
                      onChange={(e) =>
                        setSectionsRows((prev) =>
                          prev.map((item, i) =>
                            i === idx ? { ...item, topicSpec: e.target.value } : item
                          )
                        )
                      }
                      placeholder="Topics e.g. Algebra:5, Geometry:5"
                      className="sm:col-span-5 rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                    />
                    <button
                      type="button"
                      disabled={sectionsRows.length <= 1}
                      onClick={() =>
                        setSectionsRows((prev) => prev.filter((_, i) => i !== idx))
                      }
                      className="sm:col-span-1 flex justify-center text-slate-400 hover:text-rose-600 disabled:opacity-40"
                      aria-label="Remove section"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                ))}
              </div>

              <div className="grid gap-2 sm:grid-cols-2 text-xs text-slate-700">
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={bpShuffleQuestions}
                    onChange={(e) => setBpShuffleQuestions(e.target.checked)}
                  />
                  <span>Shuffle Question Order per Attempt</span>
                </label>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={bpShuffleOptions}
                    onChange={(e) => setBpShuffleOptions(e.target.checked)}
                  />
                  <span>Shuffle Option Order per Attempt</span>
                </label>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={bpNegativeEnabled}
                    onChange={(e) => setBpNegativeEnabled(e.target.checked)}
                  />
                  <span>Enable Negative Marking</span>
                </label>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={bpStrictRecency}
                    onChange={(e) => setBpStrictRecency(e.target.checked)}
                  />
                  <span>Strict Recent Mock Exclusion</span>
                </label>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={bpCrossPool}
                    onChange={(e) => setBpCrossPool(e.target.checked)}
                  />
                  <span>Allow Cross-Pool Override</span>
                </label>
                <label className="flex items-center gap-2">
                  <span>Recent Mock Window:</span>
                  <input
                    type="number"
                    min={0}
                    max={25}
                    value={bpRecentLimit}
                    onChange={(e) => setBpRecentLimit(Number(e.target.value))}
                    className="w-16 rounded border border-slate-300 px-2 py-0.5 text-xs"
                  />
                </label>
              </div>

              {bpNegativeEnabled && (
                <label className="block space-y-1">
                  <span className="text-xs font-medium text-slate-700">
                    Negative Marks per Wrong Answer
                  </span>
                  <input
                    type="number"
                    min={0}
                    step={0.25}
                    value={bpNegativeMarks}
                    onChange={(e) => setBpNegativeMarks(Number(e.target.value))}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                </label>
              )}

              <button
                type="submit"
                disabled={busyAction !== null}
                className="w-full rounded-lg bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
              >
                {busyAction === 'save_blueprint' ? 'Saving Blueprint...' : 'Save Blueprint'}
              </button>
            </form>
          </section>

          {/* Preview & Generate Runner */}
          <section className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
            <h2 className="text-base font-semibold text-slate-900">
              Preview Eligibility & Generate Draft Mock
            </h2>

            <div className="space-y-3 text-sm">
              <label className="block space-y-1">
                <span className="text-xs font-medium text-slate-700">Selected Blueprint</span>
                <select
                  value={selectedBlueprintId}
                  onChange={(e) => setSelectedBlueprintId(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                >
                  <option value="">-- Choose a blueprint --</option>
                  {blueprints.map((bp) => (
                    <option key={bp.id} value={bp.id}>
                      {bp.title} (Class {bp.targetClass} • {bp.totalQuestions} Qs • v
                      {bp.blueprintVersion})
                    </option>
                  ))}
                </select>
              </label>

              <div className="grid gap-3 sm:grid-cols-3">
                <label className="sm:col-span-2 block space-y-1">
                  <span className="text-xs font-medium text-slate-700">
                    Mock Paper Title (optional)
                  </span>
                  <input
                    type="text"
                    value={genTitle}
                    onChange={(e) => setGenTitle(e.target.value)}
                    placeholder="Auto-named from blueprint if blank"
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-xs font-medium text-slate-700">Year</span>
                  <input
                    type="number"
                    value={genYear}
                    onChange={(e) => setGenYear(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                </label>
              </div>

              <label className="block space-y-1">
                <span className="text-xs font-medium text-slate-700">
                  Deterministic Seed (optional)
                </span>
                <input
                  type="text"
                  value={genSeed}
                  onChange={(e) => setGenSeed(e.target.value)}
                  placeholder="Random UUID if omitted"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </label>

              <div className="flex flex-wrap gap-3 pt-1">
                <button
                  type="button"
                  disabled={!selectedBlueprintId || busyAction !== null}
                  onClick={() => void handlePreviewBlueprint()}
                  className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                >
                  <Eye className="h-4 w-4" />
                  <span>{busyAction === 'preview' ? 'Running Preview...' : 'Dry-Run Preview'}</span>
                </button>
                <button
                  type="button"
                  disabled={!selectedBlueprintId || busyAction !== null}
                  onClick={() => void handleGenerateMock()}
                  className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
                >
                  <Sparkles className="h-4 w-4" />
                  <span>
                    {busyAction === 'generate' ? 'Generating Draft...' : 'Generate Draft Mock'}
                  </span>
                </button>
              </div>
            </div>

            {previewData && (
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 space-y-2">
                <div className="flex flex-wrap justify-between text-xs font-semibold text-slate-800">
                  <span>
                    Preview ({previewData.ok ? 'READY' : 'SHORTFALL'}):{' '}
                    {previewData.selectedQuestionCount}/{previewData.requestedQuestionCount} Qs
                  </span>
                  <span>
                    Pool: {previewData.eligiblePoolCount} • Recent Reused:{' '}
                    {previewData.reusedRecentCount}
                  </span>
                </div>
                {previewData.selectedSummary.length > 0 && (
                  <div className="max-h-48 overflow-y-auto divide-y divide-slate-200 text-xs">
                    {previewData.selectedSummary.map((q) => (
                      <div key={q.questionId} className="py-1.5 flex justify-between gap-2">
                        <span className="font-medium text-slate-800">
                          Q{q.questionNumber} • {q.sectionName}
                          {q.topicLabel ? ` (${q.topicLabel})` : ''}
                        </span>
                        <span className="text-slate-600">
                          {q.difficulty} • {q.marks}m{q.wasRecentlyUsed ? ' • recent' : ''}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* Blueprint quick-load list */}
            <div className="pt-2 border-t border-slate-200">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500 mb-2">
                Configured Blueprints ({blueprints.length})
              </h3>
              {blueprints.length === 0 ? (
                <p className="text-xs text-slate-500">No blueprints created yet.</p>
              ) : (
                <div className="space-y-1.5 max-h-44 overflow-y-auto">
                  {blueprints.map((bp) => (
                    <div
                      key={bp.id}
                      className="flex items-center justify-between rounded-lg border border-slate-200 px-3 py-2 text-xs"
                    >
                      <div>
                        <div className="font-semibold text-slate-900">{bp.title}</div>
                        <div className="text-slate-500">
                          Class {bp.targetClass} • {bp.totalQuestions} Qs • {bp.durationMinutes} min
                          • {bp.totalMarks} marks
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => loadBlueprintIntoEditor(bp)}
                        className="rounded border border-slate-300 px-2.5 py-1 font-medium text-slate-700 hover:bg-slate-50"
                      >
                        Edit
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </section>
        </div>

        {/* Generated Mock Papers + Lifecycle Detail */}
        <section className="rounded-xl border border-slate-200 bg-white overflow-hidden">
          <div className="border-b border-slate-200 px-5 py-4 flex items-center justify-between">
            <h2 className="text-base font-semibold text-slate-900">
              Generated Mock Papers ({generatedPapers.length})
            </h2>
            <span className="text-xs text-slate-500">
              Four-eyes approval required before publication
            </span>
          </div>

          {generatedPapers.length === 0 ? (
            <div className="px-5 py-8 text-center text-sm text-slate-500">
              No mock papers generated yet.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="min-w-full divide-y divide-slate-200 text-sm">
                <thead className="bg-slate-50 text-left text-xs font-semibold uppercase text-slate-500">
                  <tr>
                    <th className="px-4 py-3">Title</th>
                    <th className="px-4 py-3">Class</th>
                    <th className="px-4 py-3">Questions / Marks</th>
                    <th className="px-4 py-3">Status</th>
                    <th className="px-4 py-3">Visible</th>
                    <th className="px-4 py-3">Inspect</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {generatedPapers.map((paper) => (
                    <tr key={paper.id}>
                      <td className="px-4 py-3 font-medium text-slate-900">
                        <div>{paper.title}</div>
                        <div className="text-xs text-slate-500">
                          {paper.examName ?? paper.examSlug ?? paper.examId} • {paper.languageCode}
                        </div>
                      </td>
                      <td className="px-4 py-3 text-slate-700">Class {paper.targetClass}</td>
                      <td className="px-4 py-3 text-slate-700">
                        {paper.questionCount} Qs / {paper.totalMarks}m
                      </td>
                      <td className="px-4 py-3">
                        <span
                          className={`inline-flex rounded-full border px-2.5 py-0.5 text-xs font-semibold ${statusBadgeTone(
                            paper.lifecycleStatus
                          )}`}
                        >
                          {paper.lifecycleStatus}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-xs text-slate-600">
                        {paper.isStudentVisible ? 'Student Visible' : 'Hidden'}
                      </td>
                      <td className="px-4 py-3">
                        <button
                          type="button"
                          onClick={() => void handleOpenDetail(paper.id)}
                          className="rounded-lg border border-slate-300 px-3 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
                        >
                          Inspect & Review
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        {selectedDetail && (
          <section className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 pb-4">
              <div>
                <div className="flex items-center gap-2">
                  <ShieldCheck className="h-5 w-5 text-blue-600" />
                  <h3 className="text-lg font-bold text-slate-900">
                    {selectedDetail.paper.title}
                  </h3>
                  <span
                    className={`rounded-full border px-2.5 py-0.5 text-xs font-semibold ${statusBadgeTone(
                      selectedDetail.paper.lifecycleStatus
                    )}`}
                  >
                    {selectedDetail.paper.lifecycleStatus}
                  </span>
                </div>
                <p className="mt-1 text-xs text-slate-600">
                  {selectedDetail.questions.length} immutable questions • Shuffle Q:{' '}
                  {selectedDetail.paper.shuffleQuestions ? 'On' : 'Off'} • Shuffle Options:{' '}
                  {selectedDetail.paper.shuffleOptions ? 'On' : 'Off'}
                  {selectedDetail.run ? ` • Seed: ${selectedDetail.run.randomSeed}` : ''}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedDetail(null)}
                className="text-xs font-medium text-slate-500 hover:text-slate-800"
              >
                Close
              </button>
            </div>

            <div className="space-y-3">
              <div className="flex flex-wrap gap-2 items-center">
                <input
                  type="text"
                  value={reviewNotes}
                  onChange={(e) => setReviewNotes(e.target.value)}
                  placeholder="Review or rejection notes (required on reject)"
                  className="flex-1 min-w-[240px] rounded-lg border border-slate-300 px-3 py-1.5 text-xs"
                />
                {selectedDetail.paper.lifecycleStatus === 'draft' && (
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={() =>
                      void handleLifecycleAction(selectedDetail.paper, 'submit_for_review')
                    }
                    className="rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-amber-700"
                  >
                    Submit for Review
                  </button>
                )}
                {selectedDetail.paper.lifecycleStatus === 'in_review' && (
                  <>
                    <button
                      type="button"
                      disabled={busyAction !== null}
                      onClick={() => void handleLifecycleAction(selectedDetail.paper, 'approve')}
                      className="rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-sky-700"
                    >
                      Approve (4-Eyes)
                    </button>
                    <button
                      type="button"
                      disabled={busyAction !== null}
                      onClick={() => void handleLifecycleAction(selectedDetail.paper, 'reject')}
                      className="rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-700"
                    >
                      Reject
                    </button>
                  </>
                )}
                {selectedDetail.paper.lifecycleStatus === 'rejected' && (
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={() =>
                      void handleLifecycleAction(selectedDetail.paper, 'return_to_draft')
                    }
                    className="rounded-lg bg-slate-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-800"
                  >
                    Return to Draft
                  </button>
                )}
                {selectedDetail.paper.lifecycleStatus === 'approved' && (
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={() => void handleLifecycleAction(selectedDetail.paper, 'publish')}
                    className="rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700"
                  >
                    Publish to Students
                  </button>
                )}
                {selectedDetail.paper.lifecycleStatus === 'published' && (
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={() => void handleLifecycleAction(selectedDetail.paper, 'archive')}
                    className="rounded-lg bg-zinc-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-zinc-800"
                  >
                    Archive Mock
                  </button>
                )}
              </div>

              <div className="max-h-72 overflow-y-auto divide-y divide-slate-100 border border-slate-200 rounded-lg">
                {selectedDetail.questions.map((item) => (
                  <div key={item.questionId} className="p-3 text-xs space-y-1">
                    <div className="flex flex-wrap justify-between font-semibold text-slate-800">
                      <span>
                        Q{item.questionNumber} • {item.sectionName}
                        {item.topicLabel ? ` (${item.topicLabel})` : ''}
                      </span>
                      <span className="text-slate-500">
                        v{item.versionNumber} • {item.difficulty} • +{item.marks} / -
                        {item.negativeMarks}
                      </span>
                    </div>
                    <p className="text-slate-700 line-clamp-2">{item.questionText}</p>
                  </div>
                ))}
              </div>
            </div>
          </section>
        )}

        {/* Recent Generation Runs Audit */}
        <section className="rounded-xl border border-slate-200 bg-white overflow-hidden">
          <div className="border-b border-slate-200 px-5 py-4">
            <h2 className="text-base font-semibold text-slate-900">
              Recent Mock Generation Runs ({recentRuns.length})
            </h2>
          </div>
          {recentRuns.length === 0 ? (
            <div className="px-5 py-6 text-center text-sm text-slate-500">
              No generation runs recorded yet.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="min-w-full divide-y divide-slate-200 text-xs">
                <thead className="bg-slate-50 text-left font-semibold uppercase text-slate-500">
                  <tr>
                    <th className="px-4 py-2.5">Status</th>
                    <th className="px-4 py-2.5">Blueprint / Class</th>
                    <th className="px-4 py-2.5">Selected / Requested</th>
                    <th className="px-4 py-2.5">Seed</th>
                    <th className="px-4 py-2.5">Timestamp</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {recentRuns.map((run) => (
                    <tr key={run.id}>
                      <td className="px-4 py-2.5 font-semibold">
                        <span
                          className={
                            run.status === 'SUCCEEDED' ? 'text-emerald-700' : 'text-rose-700'
                          }
                        >
                          {run.status}
                        </span>
                      </td>
                      <td className="px-4 py-2.5 text-slate-700">
                        v{run.blueprintVersion} • Class {run.targetClass}
                      </td>
                      <td className="px-4 py-2.5 text-slate-700">
                        {run.selectedQuestionCount} / {run.requestedQuestionCount}
                      </td>
                      <td className="px-4 py-2.5 font-mono text-slate-600">{run.randomSeed}</td>
                      <td className="px-4 py-2.5 text-slate-500">{run.createdAt}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>
    </AdminNavShell>
  );
}
