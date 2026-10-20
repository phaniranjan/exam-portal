import { supabase, isSupabaseConfigured } from '@/lib/supabaseClient';
import {
  mockTestPaper,
  mockQuestions,
  mockPassages,
  mockExam,
} from '@/lib/mockData';
import type { TestPaper, Question, Passage, Exam, QuestionOptionMap } from '@/types/database';

export interface ExamPaperBundle {
  paper: TestPaper;
  questions: Question[];
  passages: Passage[];
  exam?: Exam | null;
}

/**
 * Normalizes question options safely to QuestionOptionMap.
 */
function normalizeOptions(rawOptions: unknown): QuestionOptionMap {
  if (!rawOptions) return {};
  if (typeof rawOptions === 'string') {
    try {
      return JSON.parse(rawOptions) as QuestionOptionMap;
    } catch {
      return {};
    }
  }
  return rawOptions as QuestionOptionMap;
}

/**
 * Fetches an exam paper and its associated questions/passages by slug or paper ID.
 * Falls back gracefully to realistic mock data if Supabase is unconfigured or encounters an error.
 */
export async function getTestPaperBySlug(slug: string): Promise<ExamPaperBundle> {
  const defaultFallback: ExamPaperBundle = {
    paper: mockTestPaper,
    questions: mockQuestions,
    passages: mockPassages,
    exam: mockExam,
  };

  if (!isSupabaseConfigured()) {
    return defaultFallback;
  }

  try {
    let paper: TestPaper | null = null;
    let exam: Exam | null = null;

    // 1. Try finding exam by slug first (e.g., 'aissee', 'jnvst')
    const { data: examData } = await supabase
      .from('exams')
      .select('*')
      .eq('slug', slug)
      .maybeSingle();

    if (examData) {
      exam = examData;
      // Get the latest published paper for this exam
      const { data: paperData } = await supabase
        .from('test_papers')
        .select('*')
        .eq('exam_id', examData.id)
        .eq('is_published', true)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle();

      paper = paperData;
    }

    // 2. If not found by exam slug, check if slug is directly a paper ID or matches mock paper
    if (!paper) {
      const { data: paperById } = await supabase
        .from('test_papers')
        .select('*')
        .eq('id', slug)
        .eq('is_published', true)
        .maybeSingle();

      if (paperById) {
        paper = paperById;
        const { data: linkedExam } = await supabase
          .from('exams')
          .select('*')
          .eq('id', paper.exam_id)
          .maybeSingle();
        exam = linkedExam;
      }
    }

    // If still no paper found in database, fall back
    if (!paper) {
      console.warn(`[examService] No published paper found for "${slug}". Using mock data fallback.`);
      return defaultFallback;
    }

    // 3. Fetch linked reading passages
    const { data: passagesData } = await supabase
      .from('passages')
      .select('*')
      .eq('paper_id', paper.id);

    // 4. Fetch questions ordered by question_number
    const { data: questionsData, error: questionsError } = await supabase
      .from('questions')
      .select('*')
      .eq('paper_id', paper.id)
      .order('question_number', { ascending: true });

    if (questionsError || !questionsData || questionsData.length === 0) {
      console.warn(`[examService] No questions found for paper "${paper.id}". Falling back.`);
      return defaultFallback;
    }

    const formattedQuestions: Question[] = questionsData.map((q) => ({
      ...q,
      options: normalizeOptions(q.options),
    }));

    return {
      paper,
      questions: formattedQuestions,
      passages: passagesData || [],
      exam,
    };
  } catch (err) {
    console.error('[examService] Error fetching test paper from Supabase:', err);
    return defaultFallback;
  }
}

/**
 * Fetches all published test papers for the portal directory.
 */
export async function getPublishedPapers(): Promise<TestPaper[]> {
  if (!isSupabaseConfigured()) {
    return [mockTestPaper];
  }

  try {
    const { data, error } = await supabase
      .from('test_papers')
      .select('*')
      .eq('is_published', true)
      .order('year', { ascending: false });

    if (error || !data || data.length === 0) {
      return [mockTestPaper];
    }

    return data;
  } catch (err) {
    console.error('[examService] Error fetching published papers:', err);
    return [mockTestPaper];
  }
}
