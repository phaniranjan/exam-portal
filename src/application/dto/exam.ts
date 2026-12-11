export type PublicOptionMap = Record<string, string>;

export const PUBLIC_EXAM_COLUMNS =
  'id, slug, name, target_classes, created_at';

export const PUBLIC_TEST_PAPER_COLUMNS =
  'id, exam_id, title, year, target_class, duration_minutes, total_marks, sections, is_published, created_at';

export const PUBLIC_PASSAGE_COLUMNS =
  'id, paper_id, title, content, created_at';

export const PUBLIC_QUESTION_COLUMNS =
  'id, paper_id, passage_id, section, question_number, question_text, diagram_url, options, marks, negative_marks, created_at';

export type PublicExam = {
  id: string;
  slug: string;
  name: string;
  target_classes: number[];
  created_at: string;
};

export type PublicTestPaper = {
  id: string;
  exam_id: string;
  title: string;
  year: number;
  target_class: number;
  duration_minutes: number;
  total_marks: number;
  sections: string[];
  is_published: boolean;
  created_at: string;
};

export type PublicPassage = {
  id: string;
  paper_id: string | null;
  title: string | null;
  content: string;
  created_at: string;
};

/**
 * Student-facing question DTO rendered during active CBT sessions.
 * Deliberately excludes correct_option, explanation, answer-key revisions,
 * and internal authoring/approval metadata.
 */
export type PublicQuestion = {
  id: string;
  paper_id: string;
  passage_id: string | null;
  section: string;
  question_number: number;
  question_text: string;
  diagram_url: string | null;
  options: PublicOptionMap;
  marks: number;
  negative_marks: number;
  created_at: string;
};

export type PublicExamPaperBundle = {
  paper: PublicTestPaper;
  questions: PublicQuestion[];
  passages: PublicPassage[];
  exam: PublicExam | null;
};

/**
 * Post-evaluation question review DTO.
 * Never returned during paper loading; only emitted after attempt submission
 * and server-side evaluation for an authorized attempt.
 */
export type EvaluatedQuestionReview = {
  questionId: string;
  questionNumber: number;
  section: string;
  questionText: string;
  userOption: string | null;
  correctOption: string;
  isCorrect: boolean;
  marks: number;
  explanation: string | null;
};

/**
 * Separate post-evaluation attempt scorecard and review contract.
 */
export type EvaluatedAttemptReview = {
  attemptId: string;
  paperId: string;
  score: number;
  maxScore: number;
  percentage: number;
  correctCount: number;
  incorrectCount: number;
  unansweredCount: number;
  timeTakenSeconds: number;
  answerKey: EvaluatedQuestionReview[];
};

export function normalizeOptionMap(rawOptions: unknown): PublicOptionMap {
  if (!rawOptions) return {};
  let parsed: unknown = rawOptions;
  if (typeof rawOptions === 'string') {
    try {
      parsed = JSON.parse(rawOptions);
    } catch {
      return {};
    }
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return {};
  }

  const clean: PublicOptionMap = {};
  for (const [key, value] of Object.entries(parsed)) {
    if (typeof value === 'string') {
      clean[key] = value;
    } else if (value != null) {
      clean[key] = String(value);
    }
  }
  return clean;
}

export type PublicExamInput = {
  id: string;
  slug: string;
  name: string;
  target_classes: number[];
  created_at: string;
};

export function toPublicExam(row: PublicExamInput): PublicExam {
  return {
    id: String(row.id),
    slug: String(row.slug),
    name: String(row.name),
    target_classes: Array.isArray(row.target_classes)
      ? row.target_classes.map((c) => Number(c))
      : [],
    created_at: String(row.created_at),
  };
}

export type PublicTestPaperInput = {
  id: string;
  exam_id: string;
  title: string;
  year: number;
  target_class?: number | null;
  class_level?: number | null;
  duration_minutes: number;
  total_marks: number;
  sections: string[];
  is_published: boolean;
  created_at: string;
};

export function toPublicTestPaper(row: PublicTestPaperInput): PublicTestPaper {
  return {
    id: String(row.id),
    exam_id: String(row.exam_id),
    title: String(row.title),
    year: Number(row.year),
    target_class: Number(row.target_class ?? row.class_level ?? 6),
    duration_minutes: Number(row.duration_minutes),
    total_marks: Number(row.total_marks),
    sections: Array.isArray(row.sections) ? row.sections.map((s) => String(s)) : [],
    is_published: Boolean(row.is_published),
    created_at: String(row.created_at),
  };
}

export type PublicPassageInput = {
  id: string;
  paper_id?: string | null;
  title: string | null;
  content: string;
  created_at: string;
};

export function toPublicPassage(row: PublicPassageInput): PublicPassage {
  return {
    id: String(row.id),
    paper_id: row.paper_id ?? null,
    title: row.title ?? null,
    content: String(row.content),
    created_at: String(row.created_at),
  };
}

export type PublicQuestionInput = {
  id: string;
  paper_id: string;
  passage_id: string | null;
  section: string;
  question_number: number;
  question_text: string;
  diagram_url: string | null;
  options: unknown;
  marks: number;
  negative_marks: number;
  created_at: string;
};

/**
 * Explicit allowlist projection from database or fixture Question records into PublicQuestion.
 * Never spreads the source object so answer keys and internal metadata cannot leak.
 */
export function toPublicQuestion(row: PublicQuestionInput): PublicQuestion {
  return {
    id: String(row.id),
    paper_id: String(row.paper_id),
    passage_id: row.passage_id ?? null,
    section: String(row.section),
    question_number: Number(row.question_number),
    question_text: String(row.question_text),
    diagram_url: row.diagram_url ?? null,
    options: normalizeOptionMap(row.options),
    marks: Number(row.marks ?? 1),
    negative_marks: Number(row.negative_marks ?? 0),
    created_at: String(row.created_at),
  };
}

export function toPublicExamPaperBundle(input: {
  paper: PublicTestPaperInput;
  questions: PublicQuestionInput[];
  passages: PublicPassageInput[];
  exam?: PublicExamInput | null;
}): PublicExamPaperBundle {
  return {
    paper: toPublicTestPaper(input.paper),
    questions: input.questions.map((q) => toPublicQuestion(q)),
    passages: input.passages.map((p) => toPublicPassage(p)),
    exam: input.exam ? toPublicExam(input.exam) : null,
  };
}

const FORBIDDEN_PUBLIC_KEYS = new Set([
  'correct_option',
  'correctOption',
  'explanation',
  'explanation_image_url',
  'question_answer_keys',
  'revision_number',
  'is_current',
  'prepared_by',
  'approved_by',
  'approved_at',
  'SUPABASE_SERVICE_ROLE_KEY',
  'NEXT_PUBLIC_SUPABASE_SERVICE_ROLE_KEY',
]);

/**
 * Recursively asserts that no answer-key, explanation, or privileged secret keys
 * are present on a student-facing payload.
 */
export function assertNoAnswerKeyLeak(value: unknown, currentPath = 'root'): void {
  if (value === null || typeof value !== 'object') {
    return;
  }

  if (Array.isArray(value)) {
    value.forEach((item, index) => assertNoAnswerKeyLeak(item, `${currentPath}[${index}]`));
    return;
  }

  for (const [key, nested] of Object.entries(value)) {
    if (FORBIDDEN_PUBLIC_KEYS.has(key)) {
      throw new Error(
        `Forbidden secret or answer-key field "${key}" detected at ${currentPath}.${key}`
      );
    }
    assertNoAnswerKeyLeak(nested, `${currentPath}.${key}`);
  }
}
