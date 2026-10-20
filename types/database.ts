export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[];

/**
 * Question options mapping option key (e.g., 'A', 'B', 'C', 'D') to option text or content.
 */
export type QuestionOptionKey = 'A' | 'B' | 'C' | 'D' | string;

export type QuestionOptionMap = Record<string, string>;

/**
 * CBT Question Palette Status for candidates taking the exam.
 */
export type QuestionAttemptStatus =
  | 'not_visited'
  | 'unanswered'
  | 'not_answered'
  | 'answered'
  | 'marked_for_review'
  | 'answered_and_marked';

/**
 * Supported entrance exam categories.
 */
export type ExamType = 'AISSEE' | 'JNVST' | string;

/**
 * Attempt completion status.
 */
export type AttemptStatus = 'in_progress' | 'completed' | 'abandoned' | 'timed_out';

/**
 * Represents an entrance examination (e.g., AISSEE or JNVST).
 */
export type Exam = {
  id: string;
  slug: string;
  name: string;
  code?: ExamType;
  description?: string | null;
  target_classes: number[];
  created_at: string;
  updated_at?: string;
};

export type ExamInsert = {
  id?: string;
  slug: string;
  name: string;
  code?: ExamType;
  description?: string | null;
  target_classes?: number[];
  created_at?: string;
  updated_at?: string;
};

export type ExamUpdate = Partial<ExamInsert>;

/**
 * Represents a test paper for an exam (e.g., AISSEE Class 6 2024).
 */
export type TestPaper = {
  id: string;
  exam_id: string;
  title: string;
  year: number;
  target_class: number;
  /** Backwards compatibility alias */
  class_level?: number;
  total_questions?: number;
  total_marks: number;
  duration_minutes: number;
  sections: string[];
  instructions?: string[] | null;
  is_published: boolean;
  created_at: string;
  updated_at?: string;
};

export type TestPaperInsert = {
  id?: string;
  exam_id: string;
  title: string;
  year: number;
  target_class: number;
  class_level?: number;
  total_questions?: number;
  total_marks: number;
  duration_minutes?: number;
  sections?: string[];
  instructions?: string[] | null;
  is_published?: boolean;
  created_at?: string;
  updated_at?: string;
};

export type TestPaperUpdate = Partial<TestPaperInsert>;

/**
 * Reading comprehension passage associated with questions in a test paper.
 */
export type Passage = {
  id: string;
  paper_id?: string | null;
  title: string | null;
  content: string;
  created_at: string;
};

export type PassageInsert = {
  id?: string;
  paper_id?: string | null;
  title?: string | null;
  content: string;
  created_at?: string;
};

export type PassageUpdate = Partial<PassageInsert>;

/**
 * Question entity supporting text, KaTeX formulas, optional diagram images, and options.
 */
export type Question = {
  id: string;
  paper_id: string;
  section: string;
  question_number: number;
  passage_id: string | null;
  question_text: string;
  diagram_url: string | null;
  /** Backwards compatibility alias */
  question_image_url?: string | null;
  options: QuestionOptionMap;
  correct_option: string;
  marks: number;
  negative_marks: number;
  explanation: string | null;
  explanation_image_url?: string | null;
  created_at: string;
};

export type QuestionInsert = {
  id?: string;
  paper_id: string;
  section: string;
  question_number: number;
  passage_id?: string | null;
  question_text: string;
  diagram_url?: string | null;
  question_image_url?: string | null;
  options: QuestionOptionMap;
  correct_option: string;
  marks?: number;
  negative_marks?: number;
  explanation?: string | null;
  explanation_image_url?: string | null;
  created_at?: string;
};

export type QuestionUpdate = Partial<QuestionInsert>;

/**
 * Candidate test attempt containing answers, CBT state, and calculated results.
 */
export type UserAttempt = {
  id: string;
  paper_id: string;
  user_id: string | null;
  started_at: string;
  completed_at: string | null;
  score: number;
  max_score: number;
  responses: Record<string, string>;
  palette_status: Record<string, string>;
  is_submitted: boolean;
  /** Backwards compatibility aliases */
  status?: AttemptStatus;
  total_marks?: number;
  correct_count?: number;
  incorrect_count?: number;
  unanswered_count?: number;
  accuracy?: number | null;
  time_spent_seconds?: number;
  answers?: Record<string, string>;
  question_states?: Record<string, QuestionAttemptStatus>;
  created_at: string;
  updated_at?: string;
};

export type UserAttemptInsert = {
  id?: string;
  paper_id: string;
  user_id?: string | null;
  started_at?: string;
  completed_at?: string | null;
  score?: number;
  max_score?: number;
  responses?: Record<string, string>;
  palette_status?: Record<string, string>;
  is_submitted?: boolean;
  status?: AttemptStatus;
  total_marks?: number;
  correct_count?: number;
  incorrect_count?: number;
  unanswered_count?: number;
  accuracy?: number | null;
  time_spent_seconds?: number;
  answers?: Record<string, string>;
  question_states?: Record<string, QuestionAttemptStatus>;
  created_at?: string;
  updated_at?: string;
};

export type UserAttemptUpdate = Partial<UserAttemptInsert>;

/**
 * Database schema type for typed Supabase Client.
 */
export type Database = {
  public: {
    Tables: {
      exams: {
        Row: Exam;
        Insert: ExamInsert;
        Update: ExamUpdate;
        Relationships: [];
      };
      test_papers: {
        Row: TestPaper;
        Insert: TestPaperInsert;
        Update: TestPaperUpdate;
        Relationships: [
          {
            foreignKeyName: 'test_papers_exam_id_fkey';
            columns: ['exam_id'];
            isOneToOne: false;
            referencedRelation: 'exams';
            referencedColumns: ['id'];
          }
        ];
      };
      passages: {
        Row: Passage;
        Insert: PassageInsert;
        Update: PassageUpdate;
        Relationships: [
          {
            foreignKeyName: 'passages_paper_id_fkey';
            columns: ['paper_id'];
            isOneToOne: false;
            referencedRelation: 'test_papers';
            referencedColumns: ['id'];
          }
        ];
      };
      questions: {
        Row: Question;
        Insert: QuestionInsert;
        Update: QuestionUpdate;
        Relationships: [
          {
            foreignKeyName: 'questions_paper_id_fkey';
            columns: ['paper_id'];
            isOneToOne: false;
            referencedRelation: 'test_papers';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'questions_passage_id_fkey';
            columns: ['passage_id'];
            isOneToOne: false;
            referencedRelation: 'passages';
            referencedColumns: ['id'];
          }
        ];
      };
      user_attempts: {
        Row: UserAttempt;
        Insert: UserAttemptInsert;
        Update: UserAttemptUpdate;
        Relationships: [
          {
            foreignKeyName: 'user_attempts_paper_id_fkey';
            columns: ['paper_id'];
            isOneToOne: false;
            referencedRelation: 'test_papers';
            referencedColumns: ['id'];
          }
        ];
      };
    };
    Views: Record<string, never>;
    Functions: Record<string, never>;
    Enums: Record<string, never>;
    CompositeTypes: Record<string, never>;
  };
};
