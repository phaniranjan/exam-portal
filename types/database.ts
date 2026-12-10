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
 * Attempt lifecycle status (Phase 1+ server-authoritative states alongside legacy 001 aliases).
 */
export type AttemptStatus =
  | 'CREATED'
  | 'IN_PROGRESS'
  | 'SUBMITTED'
  | 'EVALUATED'
  | 'in_progress'
  | 'completed'
  | 'abandoned'
  | 'timed_out';

export type SubmissionReason = 'USER_SUBMITTED' | 'TIME_EXPIRED';

export type EvaluationReason =
  | 'INITIAL_SUBMISSION'
  | 'ANSWER_KEY_REVISION'
  | 'ADMINISTRATIVE_CORRECTION';

export type AttemptEvaluationItemStatus = 'correct' | 'incorrect' | 'unanswered';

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
 * Protected server-side answer key revision linked to a question.
 */
export type QuestionAnswerKey = {
  id: string;
  question_id: string;
  revision_number: number;
  is_current: boolean;
  correct_option: string;
  marks: number;
  negative_marks: number;
  explanation: string | null;
  prepared_by: string | null;
  approved_by: string | null;
  approved_at: string | null;
  created_at: string;
};

export type QuestionAnswerKeyInsert = {
  id?: string;
  question_id: string;
  revision_number?: number;
  is_current?: boolean;
  correct_option: string;
  marks?: number;
  negative_marks?: number;
  explanation?: string | null;
  prepared_by?: string | null;
  approved_by?: string | null;
  approved_at?: string | null;
  created_at?: string;
};

export type QuestionAnswerKeyUpdate = Partial<QuestionAnswerKeyInsert>;

/**
 * Candidate test attempt containing answers, CBT state, lifecycle tracking, and legacy compatibility fields.
 */
export type UserAttempt = {
  id: string;
  paper_id: string;
  user_id: string | null;
  started_at: string | null;
  completed_at: string | null;
  score: number;
  max_score: number;
  responses: Record<string, string>;
  palette_status: Record<string, string>;
  is_submitted: boolean;
  /** Migration 002 server-authoritative lifecycle & idempotency columns */
  status?: AttemptStatus;
  submission_reason?: SubmissionReason | null;
  expires_at?: string | null;
  submitted_at?: string | null;
  evaluated_at?: string | null;
  submit_idempotency_key?: string | null;
  submit_request_hash?: string | null;
  last_sync_version?: number;
  active_session_token?: string | null;
  /** Backwards compatibility aliases */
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
  started_at?: string | null;
  completed_at?: string | null;
  score?: number;
  max_score?: number;
  responses?: Record<string, string>;
  palette_status?: Record<string, string>;
  is_submitted?: boolean;
  status?: AttemptStatus;
  submission_reason?: SubmissionReason | null;
  expires_at?: string | null;
  submitted_at?: string | null;
  evaluated_at?: string | null;
  submit_idempotency_key?: string | null;
  submit_request_hash?: string | null;
  last_sync_version?: number;
  active_session_token?: string | null;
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
 * Immutable evaluation revision snapshot for a submitted attempt.
 */
export type AttemptEvaluation = {
  id: string;
  attempt_id: string;
  evaluation_revision: number;
  is_current: boolean;
  supersedes_evaluation_id: string | null;
  evaluation_reason: EvaluationReason;
  scoring_algorithm_version: string;
  total_score: number;
  raw_score: number;
  max_score: number;
  percentage: number;
  accuracy: number;
  correct_count: number | null;
  incorrect_count: number | null;
  unanswered_count: number | null;
  section_breakdown: Json;
  triggered_by: string | null;
  evaluated_at: string;
};

export type AttemptEvaluationInsert = {
  id?: string;
  attempt_id: string;
  evaluation_revision?: number;
  is_current?: boolean;
  supersedes_evaluation_id?: string | null;
  evaluation_reason?: EvaluationReason;
  scoring_algorithm_version?: string;
  total_score: number;
  raw_score: number;
  max_score: number;
  percentage?: number;
  accuracy?: number;
  correct_count?: number | null;
  incorrect_count?: number | null;
  unanswered_count?: number | null;
  section_breakdown?: Json;
  triggered_by?: string | null;
  evaluated_at?: string;
};

export type AttemptEvaluationUpdate = Partial<AttemptEvaluationInsert>;

/**
 * Per-question evaluation item tracing exact answer key revision used at evaluation time.
 */
export type AttemptEvaluationItem = {
  id: string;
  evaluation_id: string;
  question_id: string;
  answer_key_id: string;
  answer_key_revision: number;
  selected_option: string | null;
  status: AttemptEvaluationItemStatus;
  is_correct: boolean;
  marks_awarded: number;
  max_marks: number;
  created_at: string;
};

export type AttemptEvaluationItemInsert = {
  id?: string;
  evaluation_id: string;
  question_id: string;
  answer_key_id: string;
  answer_key_revision: number;
  selected_option?: string | null;
  status: AttemptEvaluationItemStatus;
  is_correct: boolean;
  marks_awarded: number;
  max_marks: number;
  created_at?: string;
};

export type AttemptEvaluationItemUpdate = Partial<AttemptEvaluationItemInsert>;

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
      question_answer_keys: {
        Row: QuestionAnswerKey;
        Insert: QuestionAnswerKeyInsert;
        Update: QuestionAnswerKeyUpdate;
        Relationships: [
          {
            foreignKeyName: 'question_answer_keys_question_id_fkey';
            columns: ['question_id'];
            isOneToOne: false;
            referencedRelation: 'questions';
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
      attempt_evaluations: {
        Row: AttemptEvaluation;
        Insert: AttemptEvaluationInsert;
        Update: AttemptEvaluationUpdate;
        Relationships: [
          {
            foreignKeyName: 'attempt_evaluations_attempt_id_fkey';
            columns: ['attempt_id'];
            isOneToOne: false;
            referencedRelation: 'user_attempts';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'attempt_evaluations_supersedes_evaluation_id_fkey';
            columns: ['supersedes_evaluation_id'];
            isOneToOne: false;
            referencedRelation: 'attempt_evaluations';
            referencedColumns: ['id'];
          }
        ];
      };
      attempt_evaluation_items: {
        Row: AttemptEvaluationItem;
        Insert: AttemptEvaluationItemInsert;
        Update: AttemptEvaluationItemUpdate;
        Relationships: [
          {
            foreignKeyName: 'attempt_evaluation_items_evaluation_id_fkey';
            columns: ['evaluation_id'];
            isOneToOne: false;
            referencedRelation: 'attempt_evaluations';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'attempt_evaluation_items_question_id_fkey';
            columns: ['question_id'];
            isOneToOne: false;
            referencedRelation: 'questions';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'attempt_evaluation_items_answer_key_id_fkey';
            columns: ['answer_key_id'];
            isOneToOne: false;
            referencedRelation: 'question_answer_keys';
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
