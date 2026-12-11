import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('server-only', () => ({}));
import {
  PUBLIC_EXAM_COLUMNS,
  PUBLIC_PASSAGE_COLUMNS,
  PUBLIC_QUESTION_COLUMNS,
  PUBLIC_TEST_PAPER_COLUMNS,
  assertNoAnswerKeyLeak,
} from '@/src/application/dto/exam';
import { mockQuestions } from '@/lib/mockData';

const mockSelectCalls: Array<{ table: string; columns: string }> = [];
let mockServerConfigured = false;
let mockDbRows: {
  exam: Record<string, unknown> | null;
  paper: Record<string, unknown> | null;
  papersList: Array<Record<string, unknown>>;
  passages: Array<Record<string, unknown>>;
  questions: Array<Record<string, unknown>>;
} = {
  exam: null,
  paper: null,
  papersList: [],
  passages: [],
  questions: [],
};

function makeQueryBuilder(table: string) {
  const builder: Record<string, unknown> = {
    select(columns: string) {
      mockSelectCalls.push({ table, columns });
      return builder;
    },
    eq() {
      return builder;
    },
    order() {
      return builder;
    },
    limit() {
      return builder;
    },
    maybeSingle: async () => {
      if (table === 'exams') return { data: mockDbRows.exam, error: null };
      if (table === 'test_papers') return { data: mockDbRows.paper, error: null };
      return { data: null, error: null };
    },
    then(resolve: (value: { data: Array<Record<string, unknown>>; error: null }) => void) {
      if (table === 'passages') {
        resolve({ data: mockDbRows.passages, error: null });
      } else if (table === 'questions') {
        resolve({ data: mockDbRows.questions, error: null });
      } else if (table === 'test_papers') {
        resolve({ data: mockDbRows.papersList, error: null });
      } else {
        resolve({ data: [], error: null });
      }
    },
  };
  return builder;
}

vi.mock('@/lib/supabaseServer', () => ({
  isSupabaseServerConfigured: () => mockServerConfigured,
  createPublicServerSupabaseClient: () =>
    mockServerConfigured
      ? {
          from: (table: string) => makeQueryBuilder(table),
        }
      : null,
}));

describe('examService safe DTO boundary', () => {
  beforeEach(() => {
    mockSelectCalls.length = 0;
    mockServerConfigured = false;
    mockDbRows = {
      exam: null,
      paper: null,
      papersList: [],
      passages: [],
      questions: [],
    };
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('returns public-only DTOs without answer keys or explanations when Supabase is unconfigured', async () => {
    const { getTestPaperBySlug, getPublishedPapers } = await import('@/lib/examService');

    const bundle = await getTestPaperBySlug('aissee-2024-class-6');
    const papers = await getPublishedPapers();

    expect(bundle.questions).toHaveLength(mockQuestions.length);
    expect(papers.length).toBeGreaterThan(0);

    for (const q of bundle.questions) {
      expect('correct_option' in q).toBe(false);
      expect('explanation' in q).toBe(false);
    }

    const serialized = JSON.stringify(bundle);
    expect(serialized).not.toContain('correct_option');
    expect(serialized).not.toContain('explanation');
    expect(serialized).not.toContain(mockQuestions[0].explanation as string);
    expect(() => assertNoAnswerKeyLeak(bundle)).not.toThrow();
  });

  it('selects explicit safe columns instead of * and strips unexpected keys returned by DB', async () => {
    mockServerConfigured = true;
    mockDbRows = {
      exam: {
        id: 'exam-1',
        slug: 'aissee',
        name: 'AISSEE',
        target_classes: [6, 9],
        created_at: '2026-01-01T00:00:00.000Z',
      },
      paper: {
        id: 'paper-1',
        exam_id: 'exam-1',
        title: 'AISSEE 2024',
        year: 2024,
        target_class: 6,
        duration_minutes: 25,
        total_marks: 13,
        sections: ['Mathematics'],
        is_published: true,
        created_at: '2026-01-01T00:00:00.000Z',
      },
      papersList: [
        {
          id: 'paper-1',
          exam_id: 'exam-1',
          title: 'AISSEE 2024',
          year: 2024,
          target_class: 6,
          duration_minutes: 25,
          total_marks: 13,
          sections: ['Mathematics'],
          is_published: true,
          created_at: '2026-01-01T00:00:00.000Z',
        },
      ],
      passages: [
        {
          id: 'passage-1',
          paper_id: 'paper-1',
          title: 'Swift',
          content: 'Passage content',
          created_at: '2026-01-01T00:00:00.000Z',
        },
      ],
      questions: [
        {
          id: 'q-1',
          paper_id: 'paper-1',
          passage_id: 'passage-1',
          section: 'Mathematics',
          question_number: 1,
          question_text: 'What is 1 + 1?',
          diagram_url: null,
          options: { A: '1', B: '2', C: '3', D: '4' },
          marks: 3,
          negative_marks: 0,
          created_at: '2026-01-01T00:00:00.000Z',
          // Simulated unexpected leak from unhardened driver/mock: must still be stripped
          correct_option: 'B',
          explanation: 'Hidden server explanation',
        },
      ],
    };

    const { getTestPaperBySlug, getPublishedPapers } = await import('@/lib/examService');

    const bundle = await getTestPaperBySlug('aissee');
    const papers = await getPublishedPapers();

    expect(papers).toHaveLength(1);
    expect(mockSelectCalls.length).toBeGreaterThanOrEqual(4);

    for (const call of mockSelectCalls) {
      expect(call.columns).not.toContain('*');
      if (call.table === 'exams') {
        expect(call.columns).toBe(PUBLIC_EXAM_COLUMNS);
      } else if (call.table === 'test_papers') {
        expect(call.columns).toBe(PUBLIC_TEST_PAPER_COLUMNS);
      } else if (call.table === 'passages') {
        expect(call.columns).toBe(PUBLIC_PASSAGE_COLUMNS);
      } else if (call.table === 'questions') {
        expect(call.columns).toBe(PUBLIC_QUESTION_COLUMNS);
      }
    }

    expect(bundle.questions).toHaveLength(1);
    expect('correct_option' in bundle.questions[0]).toBe(false);
    expect('explanation' in bundle.questions[0]).toBe(false);
    expect(() => assertNoAnswerKeyLeak(bundle)).not.toThrow();
  });
});
