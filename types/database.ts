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

export type AccountType = 'guardian' | 'student' | 'staff';
export type AuthProvider = 'supabase_auth' | 'local_pin' | 'future_school_sso';
export type AccountStatus = 'pending_consent' | 'active' | 'suspended' | 'deactivated' | 'erased';
export type UserRoleType = 'student' | 'guardian' | 'admin' | 'content_manager' | 'reviewer';
export type RelationshipLabel = 'parent' | 'legal_guardian';
export type GuardianLinkStatus = 'active' | 'unlinked' | 'revoked';
export type ConsentVerificationMethod =
  | 'email_possession_attestation'
  | 'statutory_dpdp_pending'
  | 'statutory_dpdp_verified';
export type ConsentLegalAssuranceLevel = 'provisional_non_statutory' | 'statutory_dpdp_verified';
export type ConsentStatus = 'granted' | 'withdrawn';
export type SessionKind = 'guardian_web' | 'student_web' | 'student_mobile_future';
export type SessionRevocationReason =
  | 'LOGOUT'
  | 'PIN_RESET'
  | 'CONSENT_WITHDRAWN'
  | 'DEACTIVATED'
  | 'DEVICE_REVOKED'
  | 'ADMIN_ACTION'
  | 'EXPIRED';
export type AccountRecoveryEventType =
  | 'PIN_RESET'
  | 'UNLOCK'
  | 'DEACTIVATED'
  | 'REACTIVATED'
  | 'CONSENT_GRANTED'
  | 'CONSENT_WITHDRAWN'
  | 'ERASURE_REQUESTED'
  | 'ERASURE_COMPLETED';

export type Profile = {
  id: string;
  account_type: AccountType;
  auth_provider: AuthProvider;
  external_subject_id: string | null;
  display_name: string;
  target_class: number | null;
  birth_year: number | null;
  account_status: AccountStatus;
  deactivated_at: string | null;
  deactivated_by: string | null;
  created_at: string;
  updated_at: string;
};

export type ProfileInsert = {
  id?: string;
  account_type: AccountType;
  auth_provider: AuthProvider;
  external_subject_id?: string | null;
  display_name: string;
  target_class?: number | null;
  birth_year?: number | null;
  account_status?: AccountStatus;
  deactivated_at?: string | null;
  deactivated_by?: string | null;
  created_at?: string;
  updated_at?: string;
};

export type ProfileUpdate = Partial<ProfileInsert>;

export type UserRole = {
  id: string;
  user_id: string;
  role: UserRoleType;
  granted_by: string | null;
  created_at: string;
};

export type UserRoleInsert = {
  id?: string;
  user_id: string;
  role: UserRoleType;
  granted_by?: string | null;
  created_at?: string;
};

export type UserRoleUpdate = Partial<UserRoleInsert>;

export type GuardianStudentLink = {
  id: string;
  guardian_user_id: string;
  student_user_id: string;
  relationship_label: RelationshipLabel;
  status: GuardianLinkStatus;
  linked_at: string;
  revoked_at: string | null;
  created_at: string;
  updated_at: string;
};

export type GuardianStudentLinkInsert = {
  id?: string;
  guardian_user_id: string;
  student_user_id: string;
  relationship_label: RelationshipLabel;
  status?: GuardianLinkStatus;
  linked_at?: string;
  revoked_at?: string | null;
  created_at?: string;
  updated_at?: string;
};

export type GuardianStudentLinkUpdate = Partial<GuardianStudentLinkInsert>;

export type ConsentRecord = {
  id: string;
  student_user_id: string;
  guardian_user_id: string;
  consent_version: string;
  verification_method: ConsentVerificationMethod;
  legal_assurance_level: ConsentLegalAssuranceLevel;
  consent_status: ConsentStatus;
  granted_at: string;
  withdrawn_at: string | null;
  withdrawal_reason: string | null;
  evidence_metadata_json: Json;
  created_at: string;
};

export type ConsentRecordInsert = {
  id?: string;
  student_user_id: string;
  guardian_user_id: string;
  consent_version: string;
  verification_method: ConsentVerificationMethod;
  legal_assurance_level?: ConsentLegalAssuranceLevel;
  consent_status?: ConsentStatus;
  granted_at?: string;
  withdrawn_at?: string | null;
  withdrawal_reason?: string | null;
  evidence_metadata_json?: Json;
  created_at?: string;
};

export type ConsentRecordUpdate = Partial<ConsentRecordInsert>;

export type StudentCredential = {
  student_user_id: string;
  username: string;
  pin_hash: string;
  pin_updated_at: string;
  pin_reset_required: boolean;
  failed_pin_attempts: number;
  last_failed_at: string | null;
  locked_until: string | null;
  created_at: string;
  updated_at: string;
};

export type StudentCredentialInsert = {
  student_user_id: string;
  username: string;
  pin_hash: string;
  pin_updated_at?: string;
  pin_reset_required?: boolean;
  failed_pin_attempts?: number;
  last_failed_at?: string | null;
  locked_until?: string | null;
  created_at?: string;
  updated_at?: string;
};

export type StudentCredentialUpdate = Partial<StudentCredentialInsert>;

export type AuthSession = {
  id: string;
  user_id: string;
  session_kind: SessionKind;
  token_hash: string;
  issued_at: string;
  expires_at: string;
  last_seen_at: string;
  revoked_at: string | null;
  revoked_reason: SessionRevocationReason | null;
  device_label: string | null;
  created_at: string;
};

export type AuthSessionInsert = {
  id?: string;
  user_id: string;
  session_kind: SessionKind;
  token_hash: string;
  issued_at?: string;
  expires_at: string;
  last_seen_at?: string;
  revoked_at?: string | null;
  revoked_reason?: SessionRevocationReason | null;
  device_label?: string | null;
  created_at?: string;
};

export type AuthSessionUpdate = Partial<AuthSessionInsert>;

export type AccountRecoveryEvent = {
  id: string;
  target_user_id: string;
  actor_user_id: string;
  event_type: AccountRecoveryEventType;
  verification_context: string;
  metadata_json: Json;
  created_at: string;
};

export type AccountRecoveryEventInsert = {
  id?: string;
  target_user_id: string;
  actor_user_id: string;
  event_type: AccountRecoveryEventType;
  verification_context?: string;
  metadata_json?: Json;
  created_at?: string;
};

export type AccountRecoveryEventUpdate = Partial<AccountRecoveryEventInsert>;

export type AuthRateLimit = {
  bucket_key: string;
  attempt_count: number;
  window_started_at: string;
  blocked_until: string | null;
  updated_at: string;
};

export type AuthRateLimitInsert = {
  bucket_key: string;
  attempt_count?: number;
  window_started_at?: string;
  blocked_until?: string | null;
  updated_at?: string;
};

export type AuthRateLimitUpdate = Partial<AuthRateLimitInsert>;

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
      profiles: {
        Row: Profile;
        Insert: ProfileInsert;
        Update: ProfileUpdate;
        Relationships: [];
      };
      user_roles: {
        Row: UserRole;
        Insert: UserRoleInsert;
        Update: UserRoleUpdate;
        Relationships: [
          {
            foreignKeyName: 'user_roles_user_id_fkey';
            columns: ['user_id'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          }
        ];
      };
      guardian_student_links: {
        Row: GuardianStudentLink;
        Insert: GuardianStudentLinkInsert;
        Update: GuardianStudentLinkUpdate;
        Relationships: [
          {
            foreignKeyName: 'guardian_student_links_guardian_user_id_fkey';
            columns: ['guardian_user_id'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'guardian_student_links_student_user_id_fkey';
            columns: ['student_user_id'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          }
        ];
      };
      consent_records: {
        Row: ConsentRecord;
        Insert: ConsentRecordInsert;
        Update: ConsentRecordUpdate;
        Relationships: [
          {
            foreignKeyName: 'consent_records_student_user_id_fkey';
            columns: ['student_user_id'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'consent_records_guardian_user_id_fkey';
            columns: ['guardian_user_id'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          }
        ];
      };
      student_credentials: {
        Row: StudentCredential;
        Insert: StudentCredentialInsert;
        Update: StudentCredentialUpdate;
        Relationships: [
          {
            foreignKeyName: 'student_credentials_student_user_id_fkey';
            columns: ['student_user_id'];
            isOneToOne: true;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          }
        ];
      };
      auth_sessions: {
        Row: AuthSession;
        Insert: AuthSessionInsert;
        Update: AuthSessionUpdate;
        Relationships: [
          {
            foreignKeyName: 'auth_sessions_user_id_fkey';
            columns: ['user_id'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          }
        ];
      };
      account_recovery_events: {
        Row: AccountRecoveryEvent;
        Insert: AccountRecoveryEventInsert;
        Update: AccountRecoveryEventUpdate;
        Relationships: [
          {
            foreignKeyName: 'account_recovery_events_target_user_id_fkey';
            columns: ['target_user_id'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'account_recovery_events_actor_user_id_fkey';
            columns: ['actor_user_id'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          }
        ];
      };
      auth_rate_limits: {
        Row: AuthRateLimit;
        Insert: AuthRateLimitInsert;
        Update: AuthRateLimitUpdate;
        Relationships: [];
      };
    };
    Views: Record<string, never>;
    Functions: Record<string, never>;
    Enums: Record<string, never>;
    CompositeTypes: Record<string, never>;
  };
};
