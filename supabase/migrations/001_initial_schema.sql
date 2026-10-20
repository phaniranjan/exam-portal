-- Migration: 001_initial_schema.sql
-- Description: Core schema for AISSEE / JNVST Exam Portal (Exams, Test Papers, Passages, Questions, and User Attempts)

-- 1. Enable pgcrypto for UUID generation (if not already enabled)
CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- 2. Exams Table (e.g., AISSEE, JNVST)
CREATE TABLE IF NOT EXISTS public.exams (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  slug TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  target_classes INT[] NOT NULL DEFAULT '{6, 9}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 3. Test Papers Table
CREATE TABLE IF NOT EXISTS public.test_papers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  exam_id UUID NOT NULL REFERENCES public.exams(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  year INT NOT NULL,
  target_class INT NOT NULL CHECK (target_class IN (6, 9)),
  duration_minutes INT NOT NULL DEFAULT 150,
  total_marks NUMERIC NOT NULL DEFAULT 0,
  sections TEXT[] NOT NULL DEFAULT '{}',
  is_published BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 4. Passages Table (for Reading Comprehension)
CREATE TABLE IF NOT EXISTS public.passages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  paper_id UUID REFERENCES public.test_papers(id) ON DELETE CASCADE,
  title TEXT,
  content TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 5. Questions Table
CREATE TABLE IF NOT EXISTS public.questions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  paper_id UUID NOT NULL REFERENCES public.test_papers(id) ON DELETE CASCADE,
  passage_id UUID REFERENCES public.passages(id) ON DELETE SET NULL,
  section TEXT NOT NULL,
  question_number INT NOT NULL,
  question_text TEXT NOT NULL,
  diagram_url TEXT,
  options JSONB NOT NULL DEFAULT '{}'::jsonb,
  correct_option VARCHAR(10) NOT NULL,
  marks NUMERIC NOT NULL DEFAULT 1,
  negative_marks NUMERIC NOT NULL DEFAULT 0,
  explanation TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_paper_question_number UNIQUE (paper_id, question_number)
);

-- 6. User Attempts Table (CBT progress & completed attempts)
CREATE TABLE IF NOT EXISTS public.user_attempts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID,
  paper_id UUID NOT NULL REFERENCES public.test_papers(id) ON DELETE CASCADE,
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  completed_at TIMESTAMPTZ,
  score NUMERIC NOT NULL DEFAULT 0,
  max_score NUMERIC NOT NULL DEFAULT 0,
  responses JSONB NOT NULL DEFAULT '{}'::jsonb,
  palette_status JSONB NOT NULL DEFAULT '{}'::jsonb,
  is_submitted BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 7. Performance Indexes
CREATE INDEX IF NOT EXISTS idx_exams_slug ON public.exams(slug);
CREATE INDEX IF NOT EXISTS idx_test_papers_exam_id ON public.test_papers(exam_id);
CREATE INDEX IF NOT EXISTS idx_test_papers_published ON public.test_papers(is_published);
CREATE INDEX IF NOT EXISTS idx_passages_paper_id ON public.passages(paper_id);
CREATE INDEX IF NOT EXISTS idx_questions_paper_id ON public.questions(paper_id);
CREATE INDEX IF NOT EXISTS idx_questions_passage_id ON public.questions(passage_id);
CREATE INDEX IF NOT EXISTS idx_user_attempts_paper_id ON public.user_attempts(paper_id);
CREATE INDEX IF NOT EXISTS idx_user_attempts_user_id ON public.user_attempts(user_id);

-- 8. Enable Row Level Security (RLS) on all tables
ALTER TABLE public.exams ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.test_papers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.passages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.questions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_attempts ENABLE ROW LEVEL SECURITY;

-- 9. RLS Policies: Public Read Access for Published Exam Content
-- Exams: Viewable by anyone
CREATE POLICY "Allow public read access to exams"
  ON public.exams
  FOR SELECT
  USING (true);

-- Test Papers: Only published papers are readable publicly
CREATE POLICY "Allow public read access to published test papers"
  ON public.test_papers
  FOR SELECT
  USING (is_published = true);

-- Passages: Viewable by anyone
CREATE POLICY "Allow public read access to passages"
  ON public.passages
  FOR SELECT
  USING (true);

-- Questions: Viewable if the parent test paper is published
CREATE POLICY "Allow public read access to questions of published papers"
  ON public.questions
  FOR SELECT
  USING (
    EXISTS (
      SELECT 1 FROM public.test_papers
      WHERE test_papers.id = questions.paper_id
        AND test_papers.is_published = true
    )
  );

-- User Attempts:
-- Anyone (authenticated or guest) can insert a new exam attempt
CREATE POLICY "Allow candidates to insert attempts"
  ON public.user_attempts
  FOR INSERT
  WITH CHECK (true);

-- Candidates can view their own attempts (or anonymous attempts by ID)
CREATE POLICY "Allow candidates to read their own attempts"
  ON public.user_attempts
  FOR SELECT
  USING (
    auth.uid() = user_id
    OR user_id IS NULL
  );

-- Candidates can update their own in-progress attempts
CREATE POLICY "Allow candidates to update their own attempts"
  ON public.user_attempts
  FOR UPDATE
  USING (
    auth.uid() = user_id
    OR user_id IS NULL
  );
