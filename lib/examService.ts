import 'server-only';
import {
  createPublicServerSupabaseClient,
  isSupabaseServerConfigured,
} from '@/lib/supabaseServer';
import {
  mockTestPaper,
  mockQuestions,
  mockPassages,
  mockExam,
} from '@/lib/mockData';
import {
  PUBLIC_EXAM_COLUMNS,
  PUBLIC_PASSAGE_COLUMNS,
  PUBLIC_QUESTION_COLUMNS,
  PUBLIC_TEST_PAPER_COLUMNS,
  toPublicExamPaperBundle,
  toPublicTestPaper,
  type PublicExamInput,
  type PublicExamPaperBundle,
  type PublicPassageInput,
  type PublicQuestionInput,
  type PublicTestPaper,
  type PublicTestPaperInput,
} from '@/src/application/dto/exam';
import { assertNoAnswerKeyLeak } from '@/src/application/dto/serverAssertions';

export type ExamPaperBundle = PublicExamPaperBundle;

export class ExamCatalogError extends Error {
  readonly code: 'UNAVAILABLE';

  constructor(code: 'UNAVAILABLE', message: string) {
    super(message);
    this.name = 'ExamCatalogError';
    this.code = code;
  }
}

export function isDemoFallbackAllowed(): boolean {
  return (
    process.env.NODE_ENV !== 'production' &&
    process.env.ALLOW_UNAUTHENTICATED_DEMO === 'true'
  );
}

function getMockPublicPaperBundle(): PublicExamPaperBundle {
  const bundle = toPublicExamPaperBundle({
    paper: mockTestPaper,
    questions: mockQuestions,
    passages: mockPassages,
    exam: mockExam,
  });
  assertNoAnswerKeyLeak(bundle);
  return bundle;
}

/**
 * Fetches a published exam paper and its public questions/passages by slug or paper ID.
 * Fails closed when Supabase is unconfigured or errors occur unless explicit dev demo mode is enabled.
 * Returns `null` when Supabase succeeds cleanly and no published paper matches `slug`.
 */
export async function getTestPaperBySlug(slug: string): Promise<PublicExamPaperBundle | null> {
  if (!isSupabaseServerConfigured()) {
    if (isDemoFallbackAllowed()) {
      return getMockPublicPaperBundle();
    }
    throw new ExamCatalogError(
      'UNAVAILABLE',
      'Exam catalog service is not configured.'
    );
  }

  const supabase = createPublicServerSupabaseClient();
  if (!supabase) {
    if (isDemoFallbackAllowed()) {
      return getMockPublicPaperBundle();
    }
    throw new ExamCatalogError(
      'UNAVAILABLE',
      'Exam catalog client could not be initialized.'
    );
  }

  try {
    let paper: PublicTestPaperInput | null = null;
    let exam: PublicExamInput | null = null;

    // 1. Try finding exam by slug first (e.g., 'aissee', 'jnvst')
    const { data: examData, error: examError } = await supabase
      .from('exams')
      .select(PUBLIC_EXAM_COLUMNS)
      .eq('slug', slug)
      .maybeSingle();

    if (examError) {
      throw new ExamCatalogError(
        'UNAVAILABLE',
        `Failed to query exam catalog: ${examError.message}`
      );
    }

    if (examData) {
      exam = examData as unknown as PublicExamInput;
      // Get the latest published paper for this exam
      const { data: paperData, error: paperError } = await supabase
        .from('test_papers')
        .select(PUBLIC_TEST_PAPER_COLUMNS)
        .eq('exam_id', exam.id)
        .eq('is_published', true)
        .eq('is_student_visible', true)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle();

      if (paperError) {
        throw new ExamCatalogError(
          'UNAVAILABLE',
          `Failed to query published papers: ${paperError.message}`
        );
      }

      paper = (paperData as unknown as PublicTestPaperInput | null) ?? null;
    }

    // 2. If not found by exam slug, check if slug is directly a published paper ID
    if (!paper) {
      const { data: paperById, error: paperByIdError } = await supabase
        .from('test_papers')
        .select(PUBLIC_TEST_PAPER_COLUMNS)
        .eq('id', slug)
        .eq('is_published', true)
        .eq('is_student_visible', true)
        .maybeSingle();

      if (paperByIdError) {
        throw new ExamCatalogError(
          'UNAVAILABLE',
          `Failed to query paper by identifier: ${paperByIdError.message}`
        );
      }

      if (paperById) {
        paper = paperById as unknown as PublicTestPaperInput;
        const { data: linkedExam, error: linkedExamError } = await supabase
          .from('exams')
          .select(PUBLIC_EXAM_COLUMNS)
          .eq('id', paper.exam_id)
          .maybeSingle();

        if (linkedExamError) {
          throw new ExamCatalogError(
            'UNAVAILABLE',
            `Failed to query linked exam: ${linkedExamError.message}`
          );
        }

        exam = (linkedExam as unknown as PublicExamInput | null) ?? null;
      }
    }

    if (!paper) {
      if (isDemoFallbackAllowed()) {
        return getMockPublicPaperBundle();
      }
      return null;
    }

    // 3. Fetch linked reading passages with explicit safe column list
    const { data: passagesData, error: passagesError } = await supabase
      .from('passages')
      .select(PUBLIC_PASSAGE_COLUMNS)
      .eq('paper_id', paper.id);

    if (passagesError) {
      throw new ExamCatalogError(
        'UNAVAILABLE',
        `Failed to query paper passages: ${passagesError.message}`
      );
    }

    // 4. Fetch questions with explicit safe column list (NEVER correct_option or explanation)
    const { data: directQuestionsData, error: questionsError } = await supabase
      .from('questions')
      .select(PUBLIC_QUESTION_COLUMNS)
      .eq('paper_id', paper.id)
      .order('question_number', { ascending: true });

    if (questionsError) {
      throw new ExamCatalogError(
        'UNAVAILABLE',
        `Failed to query paper questions: ${questionsError.message}`
      );
    }

    let questionsData = directQuestionsData ?? [];
    if (questionsData.length === 0) {
      const { data: mockQuestionsData, error: mockQErr } = await supabase.rpc(
        'get_published_paper_questions',
        { p_paper_id: paper.id }
      );
      if (mockQErr) {
        throw new ExamCatalogError(
          'UNAVAILABLE',
          `Failed to query generated paper questions: ${mockQErr.message}`
        );
      }
      questionsData = (mockQuestionsData ?? []) as typeof questionsData;
    }

    if (!questionsData || questionsData.length === 0) {
      if (isDemoFallbackAllowed()) {
        return getMockPublicPaperBundle();
      }
      return null;
    }

    const extraPassageIds = Array.from(
      new Set(
        (questionsData as unknown as Array<{ passage_id?: string | null }>)
          .map((q) => q.passage_id)
          .filter((id): id is string => typeof id === 'string' && id.length > 0)
      )
    );
    let combinedPassages = (passagesData as unknown as PublicPassageInput[] | null) ?? [];
    const seenPassageIds = new Set(combinedPassages.map((p) => String(p.id)));
    const missingPassageIds = extraPassageIds.filter((id) => !seenPassageIds.has(id));
    if (missingPassageIds.length > 0) {
      const { data: extraPassages } = await supabase
        .from('passages')
        .select(PUBLIC_PASSAGE_COLUMNS)
        .in('id', missingPassageIds);
      if (extraPassages) {
        combinedPassages = [
          ...combinedPassages,
          ...(extraPassages as unknown as PublicPassageInput[]),
        ];
      }
    }

    const bundle = toPublicExamPaperBundle({
      paper,
      questions: questionsData as unknown as PublicQuestionInput[],
      passages: combinedPassages,
      exam,
    });
    assertNoAnswerKeyLeak(bundle);
    return bundle;
  } catch (err) {
    if (isDemoFallbackAllowed()) {
      return getMockPublicPaperBundle();
    }
    if (err instanceof ExamCatalogError) {
      throw err;
    }
    throw new ExamCatalogError(
      'UNAVAILABLE',
      'Unexpected error while fetching exam paper.'
    );
  }
}

/**
 * Fetches all published test papers as safe public DTOs for the portal directory.
 * Fails closed when Supabase is unconfigured or query fails unless explicit dev demo mode is enabled.
 */
export async function getPublishedPapers(): Promise<PublicTestPaper[]> {
  if (!isSupabaseServerConfigured()) {
    if (isDemoFallbackAllowed()) {
      const demo = [toPublicTestPaper(mockTestPaper)];
      assertNoAnswerKeyLeak(demo);
      return demo;
    }
    throw new ExamCatalogError(
      'UNAVAILABLE',
      'Exam catalog service is not configured.'
    );
  }

  const supabase = createPublicServerSupabaseClient();
  if (!supabase) {
    if (isDemoFallbackAllowed()) {
      const demo = [toPublicTestPaper(mockTestPaper)];
      assertNoAnswerKeyLeak(demo);
      return demo;
    }
    throw new ExamCatalogError(
      'UNAVAILABLE',
      'Exam catalog client could not be initialized.'
    );
  }

  try {
    const { data, error } = await supabase
      .from('test_papers')
      .select(PUBLIC_TEST_PAPER_COLUMNS)
      .eq('is_published', true)
      .order('year', { ascending: false });

    if (error) {
      throw new ExamCatalogError(
        'UNAVAILABLE',
        `Failed to fetch published papers: ${error.message}`
      );
    }

    if (!data || data.length === 0) {
      return [];
    }

    const papers = (data as unknown as PublicTestPaperInput[]).map((row) =>
      toPublicTestPaper(row)
    );
    assertNoAnswerKeyLeak(papers);
    return papers;
  } catch (err) {
    if (isDemoFallbackAllowed()) {
      const demo = [toPublicTestPaper(mockTestPaper)];
      assertNoAnswerKeyLeak(demo);
      return demo;
    }
    if (err instanceof ExamCatalogError) {
      throw err;
    }
    throw new ExamCatalogError(
      'UNAVAILABLE',
      'Unexpected error while fetching published papers.'
    );
  }
}
