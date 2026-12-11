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

export type ExamPaperBundle = PublicExamPaperBundle;

function getMockPublicPaperBundle(): PublicExamPaperBundle {
  return toPublicExamPaperBundle({
    paper: mockTestPaper,
    questions: mockQuestions,
    passages: mockPassages,
    exam: mockExam,
  });
}

/**
 * Fetches a published exam paper and its public questions/passages by slug or paper ID.
 * Uses explicit column selection and DTO mapping so answer keys and explanations never cross
 * the server boundary before attempt submission and evaluation.
 */
export async function getTestPaperBySlug(slug: string): Promise<PublicExamPaperBundle> {
  if (!isSupabaseServerConfigured()) {
    return getMockPublicPaperBundle();
  }

  const supabase = createPublicServerSupabaseClient();
  if (!supabase) {
    return getMockPublicPaperBundle();
  }

  try {
    let paper: PublicTestPaperInput | null = null;
    let exam: PublicExamInput | null = null;

    // 1. Try finding exam by slug first (e.g., 'aissee', 'jnvst')
    const { data: examData } = await supabase
      .from('exams')
      .select(PUBLIC_EXAM_COLUMNS)
      .eq('slug', slug)
      .maybeSingle();

    if (examData) {
      exam = examData as unknown as PublicExamInput;
      // Get the latest published paper for this exam
      const { data: paperData } = await supabase
        .from('test_papers')
        .select(PUBLIC_TEST_PAPER_COLUMNS)
        .eq('exam_id', exam.id)
        .eq('is_published', true)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle();

      paper = (paperData as unknown as PublicTestPaperInput | null) ?? null;
    }

    // 2. If not found by exam slug, check if slug is directly a published paper ID
    if (!paper) {
      const { data: paperById } = await supabase
        .from('test_papers')
        .select(PUBLIC_TEST_PAPER_COLUMNS)
        .eq('id', slug)
        .eq('is_published', true)
        .maybeSingle();

      if (paperById) {
        paper = paperById as unknown as PublicTestPaperInput;
        const { data: linkedExam } = await supabase
          .from('exams')
          .select(PUBLIC_EXAM_COLUMNS)
          .eq('id', paper.exam_id)
          .maybeSingle();
        exam = (linkedExam as unknown as PublicExamInput | null) ?? null;
      }
    }

    if (!paper) {
      console.warn(`[examService] No published paper found for "${slug}". Using public mock fallback.`);
      return getMockPublicPaperBundle();
    }

    // 3. Fetch linked reading passages with explicit safe column list
    const { data: passagesData } = await supabase
      .from('passages')
      .select(PUBLIC_PASSAGE_COLUMNS)
      .eq('paper_id', paper.id);

    // 4. Fetch questions with explicit safe column list (NEVER correct_option or explanation)
    const { data: questionsData, error: questionsError } = await supabase
      .from('questions')
      .select(PUBLIC_QUESTION_COLUMNS)
      .eq('paper_id', paper.id)
      .order('question_number', { ascending: true });

    if (questionsError || !questionsData || questionsData.length === 0) {
      console.warn(`[examService] No questions found for paper "${paper.id}". Falling back.`);
      return getMockPublicPaperBundle();
    }

    return toPublicExamPaperBundle({
      paper,
      questions: questionsData as unknown as PublicQuestionInput[],
      passages: (passagesData as unknown as PublicPassageInput[] | null) ?? [],
      exam,
    });
  } catch (err) {
    console.error('[examService] Error fetching test paper from Supabase:', err);
    return getMockPublicPaperBundle();
  }
}

/**
 * Fetches all published test papers as safe public DTOs for the portal directory.
 */
export async function getPublishedPapers(): Promise<PublicTestPaper[]> {
  if (!isSupabaseServerConfigured()) {
    return [toPublicTestPaper(mockTestPaper)];
  }

  const supabase = createPublicServerSupabaseClient();
  if (!supabase) {
    return [toPublicTestPaper(mockTestPaper)];
  }

  try {
    const { data, error } = await supabase
      .from('test_papers')
      .select(PUBLIC_TEST_PAPER_COLUMNS)
      .eq('is_published', true)
      .order('year', { ascending: false });

    if (error || !data || data.length === 0) {
      return [toPublicTestPaper(mockTestPaper)];
    }

    return (data as unknown as PublicTestPaperInput[]).map((row) => toPublicTestPaper(row));
  } catch (err) {
    console.error('[examService] Error fetching published papers:', err);
    return [toPublicTestPaper(mockTestPaper)];
  }
}
