'use client';

import { useState } from 'react';
import MathText from '@/components/exam/MathText';
import type { AdminTaxonomyOverviewDto } from '@/src/application/dto/admin';

export interface QuestionEditorSubmitValues {
  readonly examId: string;
  readonly targetClass: 6 | 9;
  readonly subjectId: string;
  readonly sectionId: string;
  readonly topicLabel: string;
  readonly difficulty: 'easy' | 'medium' | 'difficult';
  readonly originYear: string;
  readonly questionText: string;
  readonly optionA: string;
  readonly optionB: string;
  readonly optionC: string;
  readonly optionD: string;
  readonly correctOption: 'A' | 'B' | 'C' | 'D';
  readonly marks: number;
  readonly negativeMarks: number;
  readonly explanation: string;
  readonly diagramUrl: string;
}

export interface QuestionEditorFormProps {
  readonly taxonomy: AdminTaxonomyOverviewDto;
  readonly initialValues?: Partial<QuestionEditorSubmitValues>;
  readonly submitLabel: string;
  readonly submitting: boolean;
  readonly onSubmit: (values: QuestionEditorSubmitValues) => Promise<void> | void;
  readonly onCancel?: () => void;
}

export default function QuestionEditorForm({
  taxonomy,
  initialValues,
  submitLabel,
  submitting,
  onSubmit,
  onCancel,
}: QuestionEditorFormProps) {
  const defaultExam = initialValues?.examId ?? taxonomy.exams[0]?.id ?? '';
  const defaultClass = initialValues?.targetClass ?? 6;
  const matchingSubjects = taxonomy.subjects.filter(
    (s) => s.examId === defaultExam && s.targetClass === defaultClass
  );
  const defaultSubject = initialValues?.subjectId ?? matchingSubjects[0]?.id ?? '';
  const matchingSections = taxonomy.sections.filter(
    (sec) => sec.examId === defaultExam && sec.targetClass === defaultClass
  );
  const defaultSection = initialValues?.sectionId ?? matchingSections[0]?.id ?? '';

  const [examId, setExamId] = useState(defaultExam);
  const [targetClass, setTargetClass] = useState<6 | 9>(defaultClass);
  const [subjectId, setSubjectId] = useState(defaultSubject);
  const [sectionId, setSectionId] = useState(defaultSection);
  const [topicLabel, setTopicLabel] = useState(initialValues?.topicLabel ?? '');
  const [difficulty, setDifficulty] = useState<'easy' | 'medium' | 'difficult'>(
    initialValues?.difficulty ?? 'medium'
  );
  const [originYear, setOriginYear] = useState(initialValues?.originYear ?? '');
  const [questionText, setQuestionText] = useState(initialValues?.questionText ?? '');
  const [optionA, setOptionA] = useState(initialValues?.optionA ?? '');
  const [optionB, setOptionB] = useState(initialValues?.optionB ?? '');
  const [optionC, setOptionC] = useState(initialValues?.optionC ?? '');
  const [optionD, setOptionD] = useState(initialValues?.optionD ?? '');
  const [correctOption, setCorrectOption] = useState<'A' | 'B' | 'C' | 'D'>(
    initialValues?.correctOption ?? 'A'
  );
  const [marks, setMarks] = useState<number>(initialValues?.marks ?? 3);
  const [negativeMarks, setNegativeMarks] = useState<number>(initialValues?.negativeMarks ?? 0);
  const [explanation, setExplanation] = useState(initialValues?.explanation ?? '');
  const [diagramUrl, setDiagramUrl] = useState(initialValues?.diagramUrl ?? '');

  const filteredSubjects = taxonomy.subjects.filter(
    (s) => s.examId === examId && s.targetClass === targetClass
  );
  const filteredSections = taxonomy.sections.filter(
    (sec) =>
      sec.examId === examId &&
      sec.targetClass === targetClass &&
      (!sec.subjectId || !subjectId || sec.subjectId === subjectId)
  );

  function handleExamOrClassChange(nextExamId: string, nextClass: 6 | 9) {
    setExamId(nextExamId);
    setTargetClass(nextClass);
    const nextSubj = taxonomy.subjects.find(
      (s) => s.examId === nextExamId && s.targetClass === nextClass
    );
    const nextSubjId = nextSubj?.id ?? '';
    setSubjectId(nextSubjId);
    const nextSec = taxonomy.sections.find(
      (sec) =>
        sec.examId === nextExamId &&
        sec.targetClass === nextClass &&
        (!sec.subjectId || !nextSubjId || sec.subjectId === nextSubjId)
    );
    setSectionId(nextSec?.id ?? '');
  }

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void onSubmit({
          examId,
          targetClass,
          subjectId,
          sectionId,
          topicLabel,
          difficulty,
          originYear,
          questionText,
          optionA,
          optionB,
          optionC,
          optionD,
          correctOption,
          marks,
          negativeMarks,
          explanation,
          diagramUrl,
        });
      }}
      className="space-y-6 rounded-xl border border-slate-200 bg-white p-6 shadow-xs"
    >
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div>
          <label htmlFor="author-exam" className="mb-1 block text-xs font-semibold text-slate-700">
            Exam
          </label>
          <select
            id="author-exam"
            required
            value={examId}
            onChange={(e) => handleExamOrClassChange(e.target.value, targetClass)}
            className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
          >
            {taxonomy.exams.map((exam) => (
              <option key={exam.id} value={exam.id}>
                {exam.name}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label htmlFor="author-class" className="mb-1 block text-xs font-semibold text-slate-700">
            Target Class
          </label>
          <select
            id="author-class"
            required
            value={targetClass}
            onChange={(e) =>
              handleExamOrClassChange(examId, Number(e.target.value) === 9 ? 9 : 6)
            }
            className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
          >
            <option value={6}>Class 6</option>
            <option value={9}>Class 9</option>
          </select>
        </div>

        <div>
          <label
            htmlFor="author-subject"
            className="mb-1 block text-xs font-semibold text-slate-700"
          >
            Subject
          </label>
          <select
            id="author-subject"
            required
            value={subjectId}
            onChange={(e) => {
              const nextSubj = e.target.value;
              setSubjectId(nextSubj);
              const nextSec = taxonomy.sections.find(
                (sec) =>
                  sec.examId === examId &&
                  sec.targetClass === targetClass &&
                  (!sec.subjectId || sec.subjectId === nextSubj)
              );
              setSectionId(nextSec?.id ?? '');
            }}
            className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
          >
            {filteredSubjects.length === 0 ? (
              <option value="">No active subjects for class</option>
            ) : null}
            {filteredSubjects.map((subj) => (
              <option key={subj.id} value={subj.id}>
                {subj.name}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label
            htmlFor="author-section"
            className="mb-1 block text-xs font-semibold text-slate-700"
          >
            Section
          </label>
          <select
            id="author-section"
            required
            value={sectionId}
            onChange={(e) => setSectionId(e.target.value)}
            className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
          >
            {filteredSections.length === 0 ? (
              <option value="">No sections for subject</option>
            ) : null}
            {filteredSections.map((sec) => (
              <option key={sec.id} value={sec.id}>
                {sec.name}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
        <div className="lg:col-span-2">
          <label htmlFor="author-topic" className="mb-1 block text-xs font-semibold text-slate-700">
            Topic Label
          </label>
          <input
            id="author-topic"
            type="text"
            value={topicLabel}
            onChange={(e) => setTopicLabel(e.target.value)}
            placeholder="e.g. Fractions & Decimals"
            className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
          />
        </div>

        <div>
          <label
            htmlFor="author-difficulty"
            className="mb-1 block text-xs font-semibold text-slate-700"
          >
            Difficulty
          </label>
          <select
            id="author-difficulty"
            value={difficulty}
            onChange={(e) =>
              setDifficulty(
                e.target.value === 'easy' || e.target.value === 'difficult'
                  ? e.target.value
                  : 'medium'
              )
            }
            className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
          >
            <option value="easy">easy</option>
            <option value="medium">medium</option>
            <option value="difficult">difficult</option>
          </select>
        </div>

        <div>
          <label htmlFor="author-marks" className="mb-1 block text-xs font-semibold text-slate-700">
            Marks
          </label>
          <input
            id="author-marks"
            type="number"
            min={0.5}
            max={20}
            step={0.5}
            required
            value={marks}
            onChange={(e) => setMarks(Number(e.target.value))}
            className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
          />
        </div>

        <div>
          <label htmlFor="author-neg" className="mb-1 block text-xs font-semibold text-slate-700">
            Negative Marks
          </label>
          <input
            id="author-neg"
            type="number"
            min={0}
            max={19}
            step={0.25}
            value={negativeMarks}
            onChange={(e) => setNegativeMarks(Number(e.target.value))}
            className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
          />
        </div>
      </div>

      <div>
        <label htmlFor="author-stem" className="mb-1 block text-xs font-semibold text-slate-700">
          Question Stem (supports inline/block KaTeX with $...$)
        </label>
        <textarea
          id="author-stem"
          required
          rows={4}
          value={questionText}
          onChange={(e) => setQuestionText(e.target.value)}
          placeholder="Enter single-choice MCQ stem..."
          className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
        />
        {questionText.trim() ? (
          <div className="mt-2 rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm text-slate-800">
            <div className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
              Preview
            </div>
            <MathText text={questionText} />
          </div>
        ) : null}
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label htmlFor="author-opt-a" className="mb-1 block text-xs font-semibold text-slate-700">
            Option A
          </label>
          <input
            id="author-opt-a"
            type="text"
            required
            value={optionA}
            onChange={(e) => setOptionA(e.target.value)}
            className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
          />
        </div>
        <div>
          <label htmlFor="author-opt-b" className="mb-1 block text-xs font-semibold text-slate-700">
            Option B
          </label>
          <input
            id="author-opt-b"
            type="text"
            required
            value={optionB}
            onChange={(e) => setOptionB(e.target.value)}
            className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
          />
        </div>
        <div>
          <label htmlFor="author-opt-c" className="mb-1 block text-xs font-semibold text-slate-700">
            Option C
          </label>
          <input
            id="author-opt-c"
            type="text"
            required
            value={optionC}
            onChange={(e) => setOptionC(e.target.value)}
            className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
          />
        </div>
        <div>
          <label htmlFor="author-opt-d" className="mb-1 block text-xs font-semibold text-slate-700">
            Option D
          </label>
          <input
            id="author-opt-d"
            type="text"
            required
            value={optionD}
            onChange={(e) => setOptionD(e.target.value)}
            className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
          />
        </div>
      </div>

      <div className="grid gap-4 sm:grid-cols-3">
        <div>
          <label
            htmlFor="author-correct"
            className="mb-1 block text-xs font-semibold text-slate-700"
          >
            Correct Option (Protected Answer Key)
          </label>
          <select
            id="author-correct"
            value={correctOption}
            onChange={(e) =>
              setCorrectOption(
                (['A', 'B', 'C', 'D'].includes(e.target.value)
                  ? e.target.value
                  : 'A') as 'A' | 'B' | 'C' | 'D'
              )
            }
            className="w-full rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-2 text-sm font-semibold text-emerald-900"
          >
            <option value="A">Option A</option>
            <option value="B">Option B</option>
            <option value="C">Option C</option>
            <option value="D">Option D</option>
          </select>
        </div>

        <div>
          <label htmlFor="author-year" className="mb-1 block text-xs font-semibold text-slate-700">
            Origin Year (Optional)
          </label>
          <input
            id="author-year"
            type="number"
            min={1990}
            max={2100}
            value={originYear}
            onChange={(e) => setOriginYear(e.target.value)}
            placeholder="e.g. 2024"
            className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
          />
        </div>

        <div>
          <label
            htmlFor="author-diagram"
            className="mb-1 block text-xs font-semibold text-slate-700"
          >
            Diagram URL / Asset Path (Optional)
          </label>
          <input
            id="author-diagram"
            type="text"
            value={diagramUrl}
            onChange={(e) => setDiagramUrl(e.target.value)}
            placeholder="/diagrams/geometry-1.png"
            className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
          />
        </div>
      </div>

      <div>
        <label
          htmlFor="author-explanation"
          className="mb-1 block text-xs font-semibold text-slate-700"
        >
          Solution Explanation (Protected until post-submission review)
        </label>
        <textarea
          id="author-explanation"
          rows={3}
          value={explanation}
          onChange={(e) => setExplanation(e.target.value)}
          placeholder="Step-by-step worked solution for post-exam review..."
          className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
        />
      </div>

      <div className="flex flex-wrap justify-end gap-2 border-t border-slate-100 pt-4">
        {onCancel ? (
          <button
            type="button"
            onClick={onCancel}
            className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
          >
            Cancel
          </button>
        ) : null}
        <button
          type="submit"
          disabled={submitting}
          className="rounded-lg bg-slate-900 px-5 py-2 text-sm font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
        >
          {submitting ? 'Saving...' : submitLabel}
        </button>
      </div>
    </form>
  );
}
