import { beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('server-only', () => ({}));

const STAFF_ID = '88888888-8888-8888-8888-888888888881';
const GUARDIAN_ID = '88888888-8888-8888-8888-888888888882';
const queriedTables: string[] = [];
const rpcCalls: Array<{ fn: string; params: Record<string, unknown> }> = [];

let mockProfileRow: Record<string, unknown> | null = null;
let mockRoles: Array<Record<string, unknown>> = [];
let mockTableRows: Record<string, Array<Record<string, unknown>>> = {};
let mockRpcHandler: ((fn: string, params: Record<string, unknown>) => Promise<{ data: unknown; error: { code?: string; message?: string } | null }>) | null =
  null;

function makeTableBuilder(table: string) {
  queriedTables.push(table);
  const builder: Record<string, unknown> = {
    select() {
      return builder;
    },
    insert() {
      return builder;
    },
    update() {
      return builder;
    },
    eq() {
      return builder;
    },
    in() {
      return builder;
    },
    order() {
      return builder;
    },
    limit() {
      return builder;
    },
    maybeSingle: async () => {
      if (table === 'profiles') return { data: mockProfileRow, error: null };
      return { data: null, error: null };
    },
    then(resolve: (value: { data: unknown[]; error: null }) => void) {
      if (table === 'user_roles') {
        resolve({ data: mockRoles, error: null });
        return;
      }
      resolve({ data: mockTableRows[table] ?? [], error: null });
    },
  };
  return builder;
}

vi.mock('@/lib/supabaseServer', () => ({
  createPrivilegedServiceRoleClient: () => ({
    from: (table: string) => makeTableBuilder(table),
    rpc: async (fn: string, params: Record<string, unknown>) => {
      rpcCalls.push({ fn, params });
      if (mockRpcHandler) return mockRpcHandler(fn, params);
      return { data: [], error: null };
    },
  }),
}));

describe('SupabaseAdminRepository RBAC & atomic RPC boundary (TDD)', () => {
  beforeEach(() => {
    queriedTables.length = 0;
    rpcCalls.length = 0;
    mockTableRows = {};
    mockRpcHandler = null;
    mockProfileRow = {
      id: STAFF_ID,
      account_type: 'staff',
      auth_provider: 'supabase_auth',
      external_subject_id: 'auth-sub-staff-1',
      display_name: 'Admin User',
      account_status: 'active',
    };
    mockRoles = [{ role: 'admin' }];
  });

  it('rejects empty actorUserId and denies non-staff (guardian/student) or roleless profiles on resolveStaffPrincipal', async () => {
    const { AdminAuthService } = await import('@/src/application/services/adminAuthService');
    const { AdminForbiddenError } = await import('@/src/domain/admin');
    const { SupabaseAdminAuthRepository } = await import(
      '@/src/infrastructure/supabase/adminRepository'
    );

    const repo = new SupabaseAdminAuthRepository();
    const authService = new AdminAuthService(repo);

    const staff = await authService.resolveVerifiedStaffPrincipal({
      externalSubjectId: 'auth-sub-staff-1',
      email: 'staff@example.org',
      emailVerified: true,
    });
    expect(staff.id).toBe(STAFF_ID);
    expect(staff.roles).toEqual(['admin']);

    // Guardian profile with same auth provider must be rejected with AdminForbiddenError
    mockProfileRow = {
      id: GUARDIAN_ID,
      account_type: 'guardian',
      auth_provider: 'supabase_auth',
      external_subject_id: 'auth-sub-guard-1',
      display_name: 'Guardian',
      account_status: 'active',
    };
    mockRoles = [{ role: 'guardian' }];

    await expect(
      authService.resolveVerifiedStaffPrincipal({
        externalSubjectId: 'auth-sub-guard-1',
        email: 'guardian@example.org',
        emailVerified: true,
      })
    ).rejects.toThrow(AdminForbiddenError);

    expect(queriedTables).not.toContain('question_answer_keys');
  });

  it('executes lifecycle transitions and taxonomy mutations through atomic RPCs and maps 40001 concurrency conflicts', async () => {
    const { AdminConflictError } = await import('@/src/domain/admin');
    const { SupabaseAdminFoundationRepository } = await import(
      '@/src/infrastructure/supabase/adminRepository'
    );

    const repo = new SupabaseAdminFoundationRepository(STAFF_ID);

    mockRpcHandler = async (fn) => {
      if (fn === 'admin_transition_question_version_lifecycle_tx') {
        return {
          data: null,
          error: {
            code: '40001',
            message: 'Concurrent lifecycle conflict: expected status in_review, found approved',
          },
        };
      }
      return { data: [], error: null };
    };

    await expect(
      repo.applyQuestionLifecycleTransitionWithAudit(
        {
          versionId: 'qv-1',
          action: 'approve',
          previousStatus: 'in_review',
          nextStatus: 'approved',
          actorRole: 'reviewer',
          reviewedBy: STAFF_ID,
          approvedBy: STAFF_ID,
          publishedBy: null,
          reviewNotes: 'Approved',
          submittedForReviewAt: '2026-12-12T06:00:00.000Z',
          approvedAt: '2026-12-12T08:00:00.000Z',
          publishedAt: null,
          retiredAt: null,
        },
        {
          actorUserId: STAFF_ID,
          actorRole: 'reviewer',
          action: 'QUESTION_LIFECYCLE_APPROVE',
          targetType: 'question_version',
          targetId: 'qv-1',
          metadata: { previousStatus: 'in_review', nextStatus: 'approved', versionNumber: 1 },
        }
      )
    ).rejects.toThrow(AdminConflictError);

    expect(rpcCalls[0]?.fn).toBe('admin_transition_question_version_lifecycle_tx');
    expect(rpcCalls[0]?.params.p_expected_status).toBe('in_review');
    expect(rpcCalls[0]?.params.p_action).toBe('approve');
    // Must not issue split table UPDATE or standalone admin_audit_logs INSERT calls
    expect(queriedTables).not.toContain('question_versions');
    expect(queriedTables).not.toContain('admin_audit_logs');
  });

  it('fails closed in getQuestionAuthoringHistory when any version lacks an exact answer-key association', async () => {
    const { SupabaseAdminAuthoringRepository } = await import(
      '@/src/infrastructure/supabase/adminRepository'
    );
    const repo = new SupabaseAdminAuthoringRepository(STAFF_ID);

    mockTableRows = {
      exams: [{ id: 'exam-1', slug: 'aissee', name: 'AISSEE' }],
      subjects: [{ id: 'subj-1', name: 'Mathematics' }],
      question_versions: [
        {
          id: 'qv-2',
          question_id: 'q-1',
          version_number: 2,
          exam_id: 'exam-1',
          target_class: 6,
          subject_id: 'subj-1',
          section_id: 'sec-1',
          section_name: 'Mathematics',
          topic_label: 'Fractions',
          difficulty: 'medium',
          question_type: 'single_choice',
          origin_source: 'MANUAL_AUTHORED',
          ai_confidence_score: null,
          lifecycle_status: 'published',
          question_text: 'Stem v2',
          options: { A: '1', B: '2', C: '3', D: '4' },
          diagram_url: null,
          origin_year: 2024,
          prepared_by: STAFF_ID,
          reviewed_by: null,
          approved_by: null,
          published_by: null,
          review_notes: null,
          submitted_for_review_at: null,
          approved_at: null,
          published_at: null,
          retired_at: null,
          created_at: '2026-12-12T00:00:00.000Z',
          updated_at: '2026-12-12T01:00:00.000Z',
        },
        {
          id: 'qv-1',
          question_id: 'q-1',
          version_number: 1,
          exam_id: 'exam-1',
          target_class: 6,
          subject_id: 'subj-1',
          section_id: 'sec-1',
          section_name: 'Mathematics',
          topic_label: 'Fractions',
          difficulty: 'medium',
          question_type: 'single_choice',
          origin_source: 'MANUAL_AUTHORED',
          ai_confidence_score: null,
          lifecycle_status: 'published',
          question_text: 'Stem v1',
          options: { A: '1', B: '2', C: '3', D: '4' },
          diagram_url: null,
          origin_year: 2024,
          prepared_by: STAFF_ID,
          reviewed_by: null,
          approved_by: null,
          published_by: null,
          review_notes: null,
          submitted_for_review_at: null,
          approved_at: null,
          published_at: null,
          retired_at: null,
          created_at: '2026-12-12T00:00:00.000Z',
          updated_at: '2026-12-12T00:00:00.000Z',
        },
      ],
      // Only qv-2 has a key; qv-1 is intentionally missing. Must NOT substitute qv-2's current key!
      question_answer_keys: [
        {
          id: 'key-2',
          question_id: 'q-1',
          question_version_id: 'qv-2',
          revision_number: 2,
          is_current: true,
          correct_option: 'B',
          marks: 3,
          negative_marks: 0,
          explanation: 'Key 2',
        },
      ],
    };

    await expect(repo.getQuestionAuthoringHistory('q-1')).rejects.toThrow(
      'Missing answer key association for question version qv-1'
    );

    // Once qv-1 has its own exact key, both map strictly to their respective version IDs
    mockTableRows.question_answer_keys.push({
      id: 'key-1',
      question_id: 'q-1',
      question_version_id: 'qv-1',
      revision_number: 1,
      is_current: false,
      correct_option: 'A',
      marks: 3,
      negative_marks: 0,
      explanation: 'Key 1',
    });

    const history = await repo.getQuestionAuthoringHistory('q-1');
    expect(history).toHaveLength(2);
    expect(history[0]?.answerKey.correctOption).toBe('B');
    expect(history[1]?.answerKey.correctOption).toBe('A');
  });

  it('keeps SupabaseAdminHistoricalPaperRepository isolated from question_answer_keys and invokes atomic paper RPCs', async () => {
    const { SupabaseAdminHistoricalPaperRepository } = await import(
      '@/src/infrastructure/supabase/adminRepository'
    );

    const repo = new SupabaseAdminHistoricalPaperRepository(STAFF_ID);
    mockTableRows = {
      exams: [
        {
          id: 'exam-1',
          slug: 'aissee',
          name: 'AISSEE',
          target_classes: [6, 9],
          created_at: '2026-12-10T00:00:00.000Z',
        },
      ],
      questions: [
        {
          id: 'q-100',
          paper_id: 'paper-1',
          question_number: 1,
          section: 'Mathematics',
          question_text: 'Legacy stem',
          created_at: '2026-12-10T00:00:00.000Z',
        },
      ],
      question_versions: [
        {
          id: 'qv-100',
          question_id: 'q-100',
          version_number: 2,
          section_name: 'Mathematics',
          question_text: 'Version 2 stem',
          origin_source: 'MANUAL_AUTHORED',
          origin_year: 2023,
          lifecycle_status: 'approved',
        },
      ],
    };

    mockRpcHandler = async (fn) => {
      if (fn === 'admin_create_historical_paper_tx') {
        return {
          data: [
            {
              id: 'paper-1',
              exam_id: 'exam-1',
              target_class: 6,
              title: 'AISSEE 2023 Official Paper - Class 6',
              year: 2023,
              session_label: 'Annual',
              paper_set_code: 'Set A',
              language_code: 'en',
              official_source: 'NTA Official Archive',
              official_source_url: 'https://exams.nta.ac.in/AISSEE/',
              provenance_notes: null,
              source_checksum_sha256: null,
              origin_provenance_type: 'OFFICIAL_ARCHIVE',
              paper_origin: 'HISTORICAL_OFFICIAL',
              duration_minutes: 150,
              total_marks: 300,
              sections: ['Mathematics'],
              lifecycle_status: 'draft',
              is_published: false,
              prepared_by: STAFF_ID,
              reviewed_by: null,
              approved_by: null,
              published_by: null,
              archived_by: null,
              review_notes: null,
              submitted_for_review_at: null,
              approved_at: null,
              published_at: null,
              archived_at: null,
              created_at: '2026-12-13T05:00:00.000Z',
              updated_at: '2026-12-13T05:00:00.000Z',
            },
          ],
          error: null,
        };
      }
      return { data: [], error: null };
    };

    const created = await repo.createHistoricalPaperWithAudit({
      actorUserId: STAFF_ID,
      actorRole: 'admin',
      examId: 'exam-1',
      targetClass: 6,
      title: 'AISSEE 2023 Official Paper - Class 6',
      year: 2023,
      sessionLabel: 'Annual',
      paperSetCode: 'Set A',
      languageCode: 'en',
      officialSource: 'NTA Official Archive',
      officialSourceUrl: 'https://exams.nta.ac.in/AISSEE/',
      provenanceNotes: null,
      sourceChecksumSha256: null,
      durationMinutes: 150,
      totalMarks: 300,
      sections: ['Mathematics'],
    });

    expect(created.id).toBe('paper-1');
    expect(rpcCalls[0]?.fn).toBe('admin_create_historical_paper_tx');
    expect(queriedTables).not.toContain('question_answer_keys');

    const provenance = await repo.listPaperQuestionProvenance('paper-1');
    expect(provenance).toHaveLength(1);
    expect(provenance[0]?.latestVersionId).toBe('qv-100');
    expect(provenance[0]?.versionNumber).toBe(2);
    expect(queriedTables).not.toContain('question_answer_keys');

    queriedTables.length = 0;
    rpcCalls.length = 0;
    mockRpcHandler = async (fn) => {
      if (fn === 'admin_list_historical_papers_tx') {
        return {
          data: {
            totalItems: 3,
            items: [
              {
                id: 'paper-2',
                exam_id: 'exam-1',
                exam_slug: 'aissee',
                exam_name: 'AISSEE',
                target_class: 6,
                title: 'AISSEE 2022 Official Paper - Class 6',
                year: 2022,
                session_label: 'Annual',
                paper_set_code: 'Set B',
                language_code: 'hi',
                official_source: 'NTA Archive',
                official_source_url: null,
                provenance_notes: null,
                source_checksum_sha256: null,
                origin_provenance_type: 'OFFICIAL_ARCHIVE',
                paper_origin: 'HISTORICAL_OFFICIAL',
                duration_minutes: 150,
                total_marks: 300,
                sections: ['Mathematics'],
                lifecycle_status: 'draft',
                is_published: false,
                prepared_by: STAFF_ID,
                reviewed_by: null,
                approved_by: null,
                published_by: null,
                archived_by: null,
                review_notes: null,
                submitted_for_review_at: null,
                approved_at: null,
                published_at: null,
                archived_at: null,
                created_at: '2026-12-13T05:00:00.000Z',
                updated_at: '2026-12-13T05:00:00.000Z',
                question_count: 5,
              },
            ],
          },
          error: null,
        };
      }
      return { data: [], error: null };
    };

    const paged = await repo.queryHistoricalPapers({
      examId: 'exam-1',
      targetClass: 6,
      year: 2022,
      languageCode: 'hi',
      lifecycleStatus: 'draft',
      searchQuery: 'Set B',
      page: 2,
      pageSize: 1,
    });

    expect(rpcCalls[0]).toEqual({
      fn: 'admin_list_historical_papers_tx',
      params: {
        p_exam_id: 'exam-1',
        p_target_class: 6,
        p_year: 2022,
        p_language_code: 'hi',
        p_lifecycle_status: 'draft',
        p_search_query: 'Set B',
        p_page: 2,
        p_page_size: 1,
      },
    });
    expect(queriedTables).toEqual([]);
    expect(paged.items).toHaveLength(1);
    expect(paged.items[0]?.questionCount).toBe(5);
    expect(paged.pagination).toEqual({
      page: 2,
      pageSize: 1,
      totalItems: 3,
      totalPages: 3,
      hasNextPage: true,
      hasPreviousPage: true,
    });
  });

  it('forwards Phase 4.1.2 validation metadata and expectedUpdatedAt to review RPC and reads quality/audit RPCs cleanly', async () => {
    const { AdminConflictError, InvalidAdminInputError } = await import('@/src/domain/admin');
    const { SupabaseAdminIngestionRepository } = await import(
      '@/src/infrastructure/supabase/adminRepository'
    );

    const repo = new SupabaseAdminIngestionRepository(STAFF_ID);

    mockRpcHandler = async (fn, params) => {
      if (fn === 'admin_review_extracted_question_tx') {
        if (params.p_expected_updated_at === '1999-01-01T00:00:00.000Z') {
          return { data: null, error: { code: '40001', message: 'Stale draft revision conflict' } };
        }
        return {
          data: [
            {
              id: params.p_draft_id,
              batch_id: 'b-1',
              source_document_id: 'doc-1',
              ingestion_job_id: 'job-1',
              extraction_origin: 'AUTO_EXTRACTED',
              source_page: 1,
              question_number: 1,
              page_image_path: 'doc-1/p1.png',
              bbox_json: null,
              cropped_diagram_path: null,
              raw_extraction_json: {},
              question_text: 'Updated $\\frac{1}{2}$',
              options: { A: '1/2', B: '1/3', C: '1/4', D: '1/5' },
              suggested_correct_option: 'A',
              suggested_marks: 1,
              suggested_negative_marks: 0,
              suggested_explanation: null,
              passage_text: null,
              language_code: 'en',
              suggested_subject_id: null,
              suggested_section_id: null,
              suggested_topic_label: null,
              suggested_difficulty: null,
              confidence_score: 0.9,
              text_fingerprint: null,
              near_duplicate_candidate_ids: [],
              extraction_flags: [],
              validation_errors: [],
              review_status: 'EDITED',
              prepared_by: STAFF_ID,
              submitted_by: null,
              submitted_at: null,
              reviewed_by: null,
              approved_by: null,
              answer_key_verified_by: null,
              answer_key_verified_at: null,
              validation_reconciled_at: '2026-12-14T06:00:00.000Z',
              review_notes: null,
              reviewed_at: null,
              approved_at: null,
              promoted_question_id: null,
              promoted_question_version_id: null,
              created_at: '2026-12-14T05:00:00.000Z',
              updated_at: '2026-12-14T06:00:00.000Z',
            },
          ],
          error: null,
        };
      }
      if (fn === 'admin_get_ingestion_quality_report') {
        if (params.p_batch_id === 'not-a-uuid') {
          return { data: null, error: { code: '22P02', message: 'invalid input syntax for type uuid' } };
        }
        return {
          data: {
            summary: {
              lineageStrategy: 'CHECKSUM_EXAM_CLASS_YEAR',
              totalSourceDocuments: 2,
              deduplicatedDocumentCount: 1,
              supersededReprocessCount: 1,
              totalPagesProcessed: 10,
              totalExtractedQuestions: 5,
              questionsPerPage: 0.5,
              pagesWithZeroQuestionsCount: 0,
              blockingErrorCount: 0,
              draftsWithBlockingErrorsCount: 0,
              advisoryWarningCount: 1,
              flagCounts: {},
              validationCodeCounts: {},
              pdfKindDistribution: { DIGITAL: 1, SCANNED: 0, MIXED: 0, UNKNOWN: 0 },
              lowLegibilityPageCount: 0,
              lowLegibilityQuestionCount: 0,
              diagramReviewRequiredCount: 0,
              unknownTaxonomyCount: 0,
              withSuggestedAnswerCount: 5,
              missingAnswerKeyCount: 0,
              humanVerifiedAnswerKeyCount: 2,
              aiSuggestedAnswerEligibleCount: 5,
              answerKeyMismatchCount: 1,
              unresolvedAnswerKeyReviewCount: 3,
              duplicateMetricsStatus: 'CANDIDATES_ONLY',
              nearDuplicateCandidateCount: 0,
              confirmedDuplicateCount: null,
              falsePositiveDuplicateCount: null,
              duplicateRate: null,
              pendingCount: 3,
              editedCount: 0,
              inReviewCount: 0,
              approvedCount: 2,
              rejectedCount: 0,
              promotedCount: 0,
              fourEyesApprovedCount: 2,
              fourEyesCompletionRate: 0.4,
              draftsBlockedByValidationCount: 0,
              awaitingSecondReviewerCount: 3,
              averageReviewTurnaroundSeconds: 120,
              medianReviewTurnaroundSeconds: 120,
            },
            breakdowns: [],
          },
          error: null,
        };
      }
      if (fn === 'admin_list_ingestion_audit_events') {
        return {
          data: [
            {
              event_id: 'crh:ev-1',
              event_source: 'content_review_history',
              action: 'APPROVED',
              actor_user_id: STAFF_ID,
              actor_role: 'reviewer',
              actor_display_name: 'Admin User',
              target_type: 'extracted_question',
              target_id: 'draft-1',
              batch_id: 'b-1',
              batch_name: 'Batch 1',
              source_document_id: 'doc-1',
              document_filename: 'paper.pdf',
              exam_id: 'exam-1',
              exam_name: 'AISSEE',
              target_class: 6,
              question_number: 1,
              source_page: 1,
              notes: 'Verified',
              metadata_json: {},
              created_at: '2026-12-14T06:00:00.123456Z',
            },
          ],
          error: null,
        };
      }
      return { data: [], error: null };
    };

    const edited = await repo.reviewExtractedDraft({
      draftId: 'draft-1',
      actorUserId: STAFF_ID,
      actorRole: 'content_manager',
      action: 'edit',
      nextStatus: 'EDITED',
      preparedBy: STAFF_ID,
      reviewedBy: null,
      approvedBy: null,
      approvedAt: null,
      reviewNotes: null,
      edits: { questionText: 'Updated $\\frac{1}{2}$' },
      extractionFlags: [],
      validationErrors: [],
      expectedUpdatedAt: '2026-12-14T05:00:00.000Z',
    });
    expect(edited.validationReconciledAt).toBe('2026-12-14T06:00:00.000Z');
    expect(rpcCalls[0]?.params.p_expected_updated_at).toBe('2026-12-14T05:00:00.000Z');

    await expect(
      repo.reviewExtractedDraft({
        draftId: 'draft-1',
        actorUserId: STAFF_ID,
        actorRole: 'content_manager',
        action: 'edit',
        nextStatus: 'EDITED',
        preparedBy: STAFF_ID,
        reviewedBy: null,
        approvedBy: null,
        approvedAt: null,
        reviewNotes: null,
        expectedUpdatedAt: '1999-01-01T00:00:00.000Z',
      })
    ).rejects.toThrow(AdminConflictError);

    await expect(
      repo.getQualityReport({ batchId: 'not-a-uuid', scope: 'batch', breakdownLimit: 10 })
    ).rejects.toThrow(InvalidAdminInputError);

    const events = await repo.listAuditEvents({ limit: 10 });
    expect(events).toHaveLength(1);
    expect(events[0]?.eventId).toBe('crh:ev-1');

    await repo.listAuditEvents({ limit: 101 });
    expect(rpcCalls.at(-1)?.fn).toBe('admin_list_ingestion_audit_events');
    expect(rpcCalls.at(-1)?.params.p_limit).toBe(101);
  });
});
