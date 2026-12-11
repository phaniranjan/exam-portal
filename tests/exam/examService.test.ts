import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('server-only', () => ({}));
import {
  PUBLIC_EXAM_COLUMNS,
  PUBLIC_PASSAGE_COLUMNS,
  PUBLIC_QUESTION_COLUMNS,
  PUBLIC_TEST_PAPER_COLUMNS,
} from '@/src/application/dto/exam';
import { assertNoAnswerKeyLeak } from '@/src/application/dto/serverAssertions';
import { mockQuestions } from '@/lib/mockData';

const mockSelectCalls: Array<{ table: string; columns: string }> = [];
let mockServerConfigured = false;
let mockDbError: { message: string } | null = null;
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
      if (mockDbError) return { data: null, error: mockDbError };
      if (table === 'exams') return { data: mockDbRows.exam, error: null };
      if (table === 'test_papers') return { data: mockDbRows.paper, error: null };
      return { data: null, error: null };
    },
    then(resolve: (value: { data: Array<Record<string, unknown>> | null; error: { message: string } | null }) => void) {
      if (mockDbError) {
        resolve({ data: null, error: mockDbError });
        return;
      }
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

describe('examService safe DTO and fail-closed boundary', () => {
  const originalNodeEnv = process.env.NODE_ENV;
  const originalDemoFlag = process.env.ALLOW_UNAUTHENTICATED_DEMO;

  beforeEach(() => {
    mockSelectCalls.length = 0;
    mockServerConfigured = false;
    mockDbError = null;
    mockDbRows = {
      exam: null,
      paper: null,
      papersList: [],
      passages: [],
      questions: [],
    };
    vi.stubEnv('NODE_ENV', 'test');
    delete process.env.ALLOW_UNAUTHENTICATED_DEMO;
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    if (originalNodeEnv !== undefined) {
      vi.stubEnv('NODE_ENV', originalNodeEnv);
    }
    if (originalDemoFlag !== undefined) {
      process.env.ALLOW_UNAUTHENTICATED_DEMO = originalDemoFlag;
    } else {
      delete process.env.ALLOW_UNAUTHENTICATED_DEMO;
    }
    vi.clearAllMocks();
  });

  it('serves stripped public mock DTOs only when non-production AND ALLOW_UNAUTHENTICATED_DEMO=true', async () => {
    process.env.ALLOW_UNAUTHENTICATED_DEMO = 'true';
    const { getTestPaperBySlug, getPublishedPapers } = await import('@/lib/examService');

    const bundle = await getTestPaperBySlug('aissee-2024-class-6');
    const papers = await getPublishedPapers();

    expect(bundle).not.toBeNull();
    expect(bundle?.questions).toHaveLength(mockQuestions.length);
    expect(papers.length).toBeGreaterThan(0);

    for (const q of bundle?.questions ?? []) {
      expect('correct_option' in q).toBe(false);
      expect('explanation' in q).toBe(false);
    }

    const serialized = JSON.stringify(bundle);
    expect(serialized).not.toContain('correct_option');
    expect(serialized).not.toContain('explanation');
    expect(serialized).not.toContain(mockQuestions[0].explanation as string);
    expect(() => assertNoAnswerKeyLeak(bundle)).not.toThrow();
  });

  it('fails closed in production when Supabase is unconfigured even if ALLOW_UNAUTHENTICATED_DEMO=true', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    process.env.ALLOW_UNAUTHENTICATED_DEMO = 'true';
    mockServerConfigured = false;

    const { ExamCatalogError, getPublishedPapers, getTestPaperBySlug } = await import(
      '@/lib/examService'
    );

    await expect(getTestPaperBySlug('aissee-2024-class-6')).rejects.toThrow(ExamCatalogError);
    await expect(getPublishedPapers()).rejects.toThrow(ExamCatalogError);
  });

  it('fails closed in non-production when ALLOW_UNAUTHENTICATED_DEMO is not explicitly true', async () => {
    vi.stubEnv('NODE_ENV', 'development');
    delete process.env.ALLOW_UNAUTHENTICATED_DEMO;
    mockServerConfigured = false;

    const { ExamCatalogError, getPublishedPapers, getTestPaperBySlug } = await import(
      '@/lib/examService'
    );

    await expect(getTestPaperBySlug('aissee-2024-class-6')).rejects.toThrow(ExamCatalogError);
    await expect(getPublishedPapers()).rejects.toThrow(ExamCatalogError);
  });

  it('fails closed in production when database queries fail or return missing paper/questions', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    process.env.ALLOW_UNAUTHENTICATED_DEMO = 'true';
    mockServerConfigured = true;

    const { ExamCatalogError, getPublishedPapers, getTestPaperBySlug } = await import(
      '@/lib/examService'
    );

    // 1. Missing paper in DB -> returns null / empty list (never mock fallback)
    await expect(getTestPaperBySlug('aissee-2024-class-6')).resolves.toBeNull();
    await expect(getPublishedPapers()).resolves.toEqual([]);

    // 2. DB query failure -> throws ExamCatalogError (never mock fallback)
    mockDbError = { message: 'connection refused' };
    await expect(getTestPaperBySlug('aissee-2024-class-6')).rejects.toThrow(ExamCatalogError);
    await expect(getPublishedPapers()).rejects.toThrow(ExamCatalogError);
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
          // Simulated unexpected leak: stripped before returning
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

    expect(bundle).not.toBeNull();
    expect(bundle?.questions).toHaveLength(1);
    expect('correct_option' in (bundle?.questions[0] ?? {})).toBe(false);
    expect('explanation' in (bundle?.questions[0] ?? {})).toBe(false);
    expect(() => assertNoAnswerKeyLeak(bundle)).not.toThrow();
  });
});
