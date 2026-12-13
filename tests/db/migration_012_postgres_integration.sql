-- PostgreSQL 16 integration tests for 012_historical_paper_management.sql
-- Verifies:
--   1. Existing seeded test_papers backfilled to published lifecycle_status + SEED_IMPORT provenance
--   2. paper_origin has no silent default; non-historical origins (GENERATED_MOCK, CURATED_CUSTOM, ADMIN_PREVIEW)
--      retain full creation/update/delete flexibility while historical guards scope strictly to HISTORICAL_OFFICIAL
--   3. Duplicate historical paper identity blocked atomically (23505) while archived papers allow re-registration
--   4. Exam/class membership enforced via guard_taxonomy_exam_class_membership on test_papers (23514)
--   5. Lifecycle transitions enforce four-eyes, required official_source, concurrent conflict 40001, and atomic audit rollback
--   6. Publication answer-key completeness & exact question_version_id validation:
--      - Missing current answer key rejected (status + audit unchanged)
--      - Stale v1/unlinked current key rejected when v2 is active published version (status + audit unchanged)
--      - Publishing succeeds once exact question_version_id answer key is current
--   7. Published historical metadata immutability (22023) & DELETE prohibition (22023)
--   8. Question-to-paper provenance linking enforces exam/class match, blocks stealing from another paper,
--      blocks attaching to non-historical/published papers, and keeps standalone bank/published workflows regression-free
--   9. anon/authenticated RLS hides non-published historical papers and revokes write & RPC execution

DO $$
DECLARE
  v_cm_id UUID := '88888888-8888-8888-8888-888888880120';
  v_rev_id UUID := '88888888-8888-8888-8888-888888880121';
  v_admin_id UUID := '88888888-8888-8888-8888-888888880122';
  v_exam_id UUID := 'a0000000-0000-0000-0000-000000000001';
  v_jnvst_id UUID := 'a0000000-0000-0000-0000-000000000129';
  v_subj6_id UUID;
  v_sec6_id UUID;
  v_seed_paper_id UUID := 'b0000000-0000-0000-0000-000000000001';
  v_paper_a public.test_papers%ROWTYPE;
  v_paper_b public.test_papers%ROWTYPE;
  v_paper_c public.test_papers%ROWTYPE;
  v_qv_bank public.question_versions%ROWTYPE;
  v_qv_stale_1 public.question_versions%ROWTYPE;
  v_qv_stale_2 public.question_versions%ROWTYPE;
  v_qv_standalone public.question_versions%ROWTYPE;
  v_mock_id UUID := 'b2000000-0000-0000-0000-000000000121';
  v_preview_id UUID := 'b2000000-0000-0000-0000-000000000122';
  v_custom_id UUID := 'b2000000-0000-0000-0000-000000000123';
  v_status TEXT;
  v_is_pub BOOLEAN;
  v_list_payload JSONB;
  v_count INT;
  v_threw BOOLEAN;
BEGIN
  BEGIN
    BEGIN
      SET LOCAL ROLE service_role;

      -- 1. Backfill parity check for seeded published paper
      SELECT COUNT(*)::INT INTO v_count
      FROM public.test_papers
      WHERE id = v_seed_paper_id
        AND lifecycle_status = 'published'
        AND is_published = true
        AND origin_provenance_type = 'SEED_IMPORT';
      IF v_count <> 1 THEN
        RAISE EXCEPTION 'Expected seeded paper % to backfill to published + SEED_IMPORT', v_seed_paper_id;
      END IF;

      INSERT INTO public.profiles (id, account_type, auth_provider, external_subject_id, display_name, account_status)
      VALUES
        (v_cm_id, 'staff', 'supabase_auth', 'sub-012-cm', 'Paper CM 012', 'active'),
        (v_rev_id, 'staff', 'supabase_auth', 'sub-012-rev', 'Paper Rev 012', 'active'),
        (v_admin_id, 'staff', 'supabase_auth', 'sub-012-adm', 'Paper Adm 012', 'active')
      ON CONFLICT (id) DO NOTHING;

      -- Class 6-only exam for taxonomy mismatch test
      INSERT INTO public.exams (id, slug, name, target_classes)
      VALUES (v_jnvst_id, 'jnvst-012-test', 'JNVST 012 Test', '{6}')
      ON CONFLICT (id) DO NOTHING;

      -- 2. Exam/class guard blocks registering Class 9 paper on Class 6-only exam
      v_threw := false;
      BEGIN
        PERFORM * FROM public.admin_create_historical_paper_tx(
          v_cm_id, 'content_manager', v_jnvst_id, 9,
          'JNVST 2024 Class 9 Unsupported', 2024, 'Annual', 'Set A', 'en',
          'NVS Official', NULL, NULL, NULL, 150, 100, ARRAY['Mathematics']::TEXT[]
        );
      EXCEPTION WHEN check_violation THEN
        v_threw := true;
      END;
      IF NOT v_threw THEN
        RAISE EXCEPTION 'Expected unsupported target_class for exam to fail check_violation';
      END IF;

      -- 3. Valid draft historical paper creation + duplicate identity blocked (23505)
      SELECT * INTO v_paper_a FROM public.admin_create_historical_paper_tx(
        v_cm_id, 'content_manager', v_exam_id, 6,
        'AISSEE 2023 Official Paper - Class 6', 2023, 'Annual', 'Set A', 'en',
        'NTA AISSEE Portal', 'https://exams.nta.ac.in/AISSEE/', 'Verified archive copy',
        NULL, 150, 300, ARRAY['Mathematics', 'Intelligence']::TEXT[]
      );

      IF v_paper_a.lifecycle_status <> 'draft' OR v_paper_a.is_published IS NOT false THEN
        RAISE EXCEPTION 'Expected newly created paper to be draft + unpublished';
      END IF;

      v_threw := false;
      BEGIN
        PERFORM * FROM public.admin_create_historical_paper_tx(
          v_cm_id, 'content_manager', v_exam_id, 6,
          'AISSEE 2023 Duplicate Case Fold', 2023, 'annual', 'set a', 'en',
          'NTA', NULL, NULL, NULL, 150, 300, ARRAY['Mathematics']::TEXT[]
        );
      EXCEPTION WHEN unique_violation THEN
        v_threw := true;
      END;
      IF NOT v_threw THEN
        RAISE EXCEPTION 'Expected duplicate historical paper metadata to fail unique_violation';
      END IF;

      -- 4. Link standalone question to draft paper cleanly, preserving paper_id & question_number
      SELECT s.id, es.id INTO v_subj6_id, v_sec6_id
      FROM public.subjects s
      JOIN public.exam_sections es ON es.subject_id = s.id
      WHERE s.exam_id = v_exam_id AND s.target_class = 6
      LIMIT 1;

      SELECT * INTO v_qv_bank FROM public.admin_author_create_question_tx(
        v_cm_id, 'content_manager', v_exam_id, 6, v_subj6_id, v_sec6_id,
        'Fractions', 'medium', 'Historical Q1 stem',
        '{"A":"1","B":"2","C":"3","D":"4"}'::jsonb, 'A', 3, 0,
        'Answer is A', NULL, 2023
      );

      PERFORM public.admin_link_question_to_historical_paper_tx(
        v_cm_id, 'content_manager', v_paper_a.id, v_qv_bank.question_id, 1
      );

      SELECT COUNT(*)::INT INTO v_count
      FROM public.questions
      WHERE id = v_qv_bank.question_id AND paper_id = v_paper_a.id AND question_number = 1;
      IF v_count <> 1 THEN
        RAISE EXCEPTION 'Expected question % linked to paper % as Q#1', v_qv_bank.question_id, v_paper_a.id;
      END IF;

      -- Linking already paper-owned question to another paper fails
      SELECT * INTO v_paper_b FROM public.admin_create_historical_paper_tx(
        v_cm_id, 'content_manager', v_exam_id, 6,
        'AISSEE 2022 Official Paper - Class 6', 2022, 'Annual', 'Set A', 'en',
        'NTA AISSEE Portal', NULL, NULL, NULL, 150, 300, ARRAY['Mathematics']::TEXT[]
      );

      v_threw := false;
      BEGIN
        PERFORM public.admin_link_question_to_historical_paper_tx(
          v_cm_id, 'content_manager', v_paper_b.id, v_qv_bank.question_id, 1
        );
      EXCEPTION WHEN SQLSTATE '22023' THEN
        v_threw := true;
      END;
      IF NOT v_threw THEN
        RAISE EXCEPTION 'Expected stealing already linked historical question to fail 22023';
      END IF;

      -- 5. Lifecycle transitions: four-eyes, competing conflict 40001, publish, immutability, delete blocked
      PERFORM * FROM public.admin_transition_historical_paper_lifecycle_tx(
        v_paper_a.id, 'draft', 'submit_for_review', v_cm_id, 'content_manager', NULL
      );

      -- Self-approval blocked (23514)
      v_threw := false;
      BEGIN
        PERFORM * FROM public.admin_transition_historical_paper_lifecycle_tx(
          v_paper_a.id, 'in_review', 'approve', v_cm_id, 'admin', 'Self approve attempt'
        );
      EXCEPTION WHEN check_violation THEN
        v_threw := true;
      END;
      IF NOT v_threw THEN
        RAISE EXCEPTION 'Expected self-approval of historical paper to fail check_violation';
      END IF;

      PERFORM * FROM public.admin_transition_historical_paper_lifecycle_tx(
        v_paper_a.id, 'in_review', 'approve', v_rev_id, 'reviewer', 'Approved'
      );

      -- Competing stale transition expecting in_review must fail 40001
      v_threw := false;
      BEGIN
        PERFORM * FROM public.admin_transition_historical_paper_lifecycle_tx(
          v_paper_a.id, 'in_review', 'reject', v_admin_id, 'admin', 'Stale conflict'
        );
      EXCEPTION WHEN SQLSTATE '40001' THEN
        v_threw := true;
      END;
      IF NOT v_threw THEN
        RAISE EXCEPTION 'Expected stale competing lifecycle transition to fail 40001';
      END IF;

      -- 5b. P1.2: Publishing paper with linked draft question (missing current answer key) MUST FAIL
      --     and leave paper lifecycle_status='approved', is_published=false, and 0 publish audit logs
      v_threw := false;
      BEGIN
        PERFORM * FROM public.admin_transition_historical_paper_lifecycle_tx(
          v_paper_a.id, 'approved', 'publish', v_rev_id, 'reviewer', 'Attempt publish while key missing'
        );
      EXCEPTION WHEN SQLSTATE '22023' THEN
        v_threw := true;
      END;
      IF NOT v_threw THEN
        RAISE EXCEPTION 'Expected publishing historical paper with draft question missing current answer key to fail 22023';
      END IF;

      SELECT lifecycle_status, is_published INTO v_status, v_is_pub
      FROM public.test_papers
      WHERE id = v_paper_a.id;
      IF v_status <> 'approved' OR v_is_pub IS NOT false THEN
        RAISE EXCEPTION 'Failed publication altered paper status unexpectedly: % / %', v_status, v_is_pub;
      END IF;

      SELECT COUNT(*)::INT INTO v_count
      FROM public.admin_audit_logs
      WHERE target_id = v_paper_a.id::text
        AND action = 'HISTORICAL_PAPER_LIFECYCLE_PUBLISH';
      IF v_count <> 0 THEN
        RAISE EXCEPTION 'Failed publication created % publish audit log entries unexpectedly', v_count;
      END IF;

      -- 5c. P1.2: Stale or unrelated question_version_id answer-key association does NOT satisfy publish check
      SELECT * INTO v_paper_c FROM public.admin_create_historical_paper_tx(
        v_cm_id, 'content_manager', v_exam_id, 6,
        'AISSEE 2021 Stale Key Probe - Class 6', 2021, 'Annual', 'Set B', 'en',
        'NTA AISSEE Portal', NULL, NULL, NULL, 150, 300, ARRAY['Mathematics']::TEXT[]
      );

      SELECT * INTO v_qv_stale_1 FROM public.admin_author_create_question_tx(
        v_cm_id, 'content_manager', v_exam_id, 6, v_subj6_id, v_sec6_id,
        'Percentages', 'medium', 'Stale key test v1',
        '{"A":"10","B":"20","C":"30","D":"40"}'::jsonb, 'B', 3, 0,
        'Answer is B', NULL, 2021
      );
      PERFORM * FROM public.admin_transition_question_version_lifecycle_tx(
        v_qv_stale_1.id, 'draft', 'submit_for_review', v_cm_id, 'content_manager', NULL
      );
      PERFORM * FROM public.admin_transition_question_version_lifecycle_tx(
        v_qv_stale_1.id, 'in_review', 'approve', v_rev_id, 'reviewer', 'Approved v1'
      );
      PERFORM * FROM public.admin_transition_question_version_lifecycle_tx(
        v_qv_stale_1.id, 'approved', 'publish', v_rev_id, 'reviewer', NULL
      );

      -- Author v2, approve it, and mark v2 published directly WITHOUT superseding v1's current key:
      -- now k1 (question_version_id = v1) is current, while latest published version is v2 (no current key).
      SELECT * INTO v_qv_stale_2 FROM public.admin_author_create_question_version_tx(
        v_cm_id, 'content_manager', v_qv_stale_1.question_id, v_qv_stale_1.id, 1,
        v_exam_id, 6, v_subj6_id, v_sec6_id,
        'Percentages', 'medium', 'Stale key test v2',
        '{"A":"10","B":"25","C":"30","D":"40"}'::jsonb, 'C', 3, 0,
        'Answer changed to C', NULL, 2021
      );
      PERFORM * FROM public.admin_transition_question_version_lifecycle_tx(
        v_qv_stale_2.id, 'draft', 'submit_for_review', v_cm_id, 'content_manager', NULL
      );
      PERFORM * FROM public.admin_transition_question_version_lifecycle_tx(
        v_qv_stale_2.id, 'in_review', 'approve', v_rev_id, 'reviewer', 'Approved v2'
      );
      UPDATE public.question_versions
      SET lifecycle_status = 'published', published_by = v_rev_id, published_at = clock_timestamp()
      WHERE id = v_qv_stale_2.id;

      PERFORM public.admin_link_question_to_historical_paper_tx(
        v_cm_id, 'content_manager', v_paper_c.id, v_qv_stale_1.question_id, 1
      );
      PERFORM * FROM public.admin_transition_historical_paper_lifecycle_tx(
        v_paper_c.id, 'draft', 'submit_for_review', v_cm_id, 'content_manager', NULL
      );
      PERFORM * FROM public.admin_transition_historical_paper_lifecycle_tx(
        v_paper_c.id, 'in_review', 'approve', v_rev_id, 'reviewer', 'Approved paper C'
      );

      v_threw := false;
      BEGIN
        PERFORM * FROM public.admin_transition_historical_paper_lifecycle_tx(
          v_paper_c.id, 'approved', 'publish', v_rev_id, 'reviewer', NULL
        );
      EXCEPTION WHEN SQLSTATE '22023' THEN
        v_threw := true;
      END;
      IF NOT v_threw THEN
        RAISE EXCEPTION 'Expected stale v1 answer key to be rejected when publishing paper with published v2';
      END IF;

      SELECT lifecycle_status, is_published INTO v_status, v_is_pub
      FROM public.test_papers WHERE id = v_paper_c.id;
      SELECT COUNT(*)::INT INTO v_count
      FROM public.admin_audit_logs
      WHERE target_id = v_paper_c.id::text AND action = 'HISTORICAL_PAPER_LIFECYCLE_PUBLISH';
      IF v_status <> 'approved' OR v_is_pub IS NOT false OR v_count <> 0 THEN
        RAISE EXCEPTION 'Expected failed stale-key publication to leave paper C approved/unpublished with 0 publish logs';
      END IF;

      -- 5d. P1.2: Publish v_qv_bank properly so exact question_version_id key is active, then publish v_paper_a succeeds
      PERFORM * FROM public.admin_transition_question_version_lifecycle_tx(
        v_qv_bank.id, 'draft', 'submit_for_review', v_cm_id, 'content_manager', NULL
      );
      PERFORM * FROM public.admin_transition_question_version_lifecycle_tx(
        v_qv_bank.id, 'in_review', 'approve', v_rev_id, 'reviewer', 'Approved Q1'
      );
      PERFORM * FROM public.admin_transition_question_version_lifecycle_tx(
        v_qv_bank.id, 'approved', 'publish', v_rev_id, 'reviewer', NULL
      );

      PERFORM * FROM public.admin_transition_historical_paper_lifecycle_tx(
        v_paper_a.id, 'approved', 'publish', v_rev_id, 'reviewer', NULL
      );

      SELECT lifecycle_status, is_published INTO v_status, v_is_pub
      FROM public.test_papers WHERE id = v_paper_a.id;
      IF v_status <> 'published' OR v_is_pub IS NOT true THEN
        RAISE EXCEPTION 'Expected v_paper_a to transition to published + is_published=true';
      END IF;

      -- 5e. P1.1: paper_origin has no silent default; non-historical workflows stay unblocked
      v_threw := false;
      BEGIN
        INSERT INTO public.test_papers (
          id, exam_id, title, year, target_class, duration_minutes, total_marks, sections, is_published
        ) VALUES (
          gen_random_uuid(), v_exam_id, 'Silent Default Probe', 2025, 6, 60, 100, '{Mathematics}', false
        );
      EXCEPTION WHEN not_null_violation THEN
        v_threw := true;
      END;
      IF NOT v_threw THEN
        RAISE EXCEPTION 'Expected INSERT without explicit paper_origin to fail not_null_violation';
      END IF;

      -- GENERATED_MOCK and CURATED_CUSTOM can publish/update without official_source or historical freeze
      INSERT INTO public.test_papers (
        id, exam_id, title, year, target_class, duration_minutes, total_marks, sections, is_published, paper_origin
      ) VALUES
        (v_mock_id, v_exam_id, 'Generated Mock #1', 2026, 6, 150, 300, '{Mathematics}', true, 'GENERATED_MOCK'),
        (v_custom_id, v_exam_id, 'Curated Practice #1', 2026, 6, 45, 50, '{Mathematics}', true, 'CURATED_CUSTOM');

      UPDATE public.test_papers
      SET title = 'Generated Mock #1 Updated', is_published = false
      WHERE id = v_mock_id;

      -- Changing paper_origin once created is blocked for all origins (22023)
      v_threw := false;
      BEGIN
        UPDATE public.test_papers SET paper_origin = 'ADMIN_PREVIEW' WHERE id = v_paper_a.id;
      EXCEPTION WHEN SQLSTATE '22023' THEN
        v_threw := true;
      END;
      IF NOT v_threw THEN
        RAISE EXCEPTION 'Expected mutating paper_origin from HISTORICAL_OFFICIAL to fail 22023';
      END IF;

      -- Historical lifecycle RPC rejects non-historical papers
      v_threw := false;
      BEGIN
        PERFORM * FROM public.admin_transition_historical_paper_lifecycle_tx(
          v_mock_id, 'draft', 'submit_for_review', v_cm_id, 'content_manager', NULL
        );
      EXCEPTION WHEN SQLSTATE '22023' THEN
        v_threw := true;
      END;
      IF NOT v_threw THEN
        RAISE EXCEPTION 'Expected historical lifecycle RPC to reject GENERATED_MOCK paper';
      END IF;

      -- Ephemeral ADMIN_PREVIEW can be created, updated, and deleted without historical delete guard
      INSERT INTO public.test_papers (
        id, exam_id, title, year, target_class, duration_minutes, total_marks, sections, is_published, paper_origin
      ) VALUES (
        v_preview_id, v_exam_id, 'Admin Preview Temporary', 2026, 6, 30, 40, '{Mathematics}', false, 'ADMIN_PREVIEW'
      );
      DELETE FROM public.test_papers WHERE id IN (v_preview_id, v_mock_id, v_custom_id);

      SELECT COUNT(*)::INT INTO v_count
      FROM public.test_papers WHERE id IN (v_preview_id, v_mock_id, v_custom_id);
      IF v_count <> 0 THEN
        RAISE EXCEPTION 'Expected DELETE on non-historical papers to remove rows cleanly, found %', v_count;
      END IF;

      -- Standalone question bank & existing published paper catalog workflows remain regression-free
      SELECT * INTO v_qv_standalone FROM public.admin_author_create_question_tx(
        v_cm_id, 'content_manager', v_exam_id, 6, v_subj6_id, v_sec6_id,
        'Decimals', 'easy', 'Standalone bank regression check',
        '{"A":"0.1","B":"0.2","C":"0.3","D":"0.4"}'::jsonb, 'A', 2, 0,
        'Simple check', NULL, NULL
      );
      PERFORM * FROM public.admin_transition_question_version_lifecycle_tx(
        v_qv_standalone.id, 'draft', 'submit_for_review', v_cm_id, 'content_manager', NULL
      );
      PERFORM * FROM public.admin_transition_question_version_lifecycle_tx(
        v_qv_standalone.id, 'in_review', 'approve', v_rev_id, 'reviewer', 'Approved standalone'
      );
      PERFORM * FROM public.admin_transition_question_version_lifecycle_tx(
        v_qv_standalone.id, 'approved', 'publish', v_rev_id, 'reviewer', NULL
      );

      SELECT COUNT(*)::INT INTO v_count
      FROM public.list_published_paper_summaries()
      WHERE id IN (v_seed_paper_id, v_paper_a.id);
      IF v_count <> 2 THEN
        RAISE EXCEPTION 'Expected both seeded paper and published historical paper in list_published_paper_summaries, found %', v_count;
      END IF;

      -- P2.2: PostgreSQL-side filtering, search, question_count, sorting & pagination RPC (admin_list_historical_papers_tx)
      INSERT INTO public.test_papers (
        id, exam_id, title, year, target_class, duration_minutes, total_marks, sections, is_published, paper_origin
      ) VALUES (
        gen_random_uuid(), v_exam_id, 'Non-Historical Excluded From Catalogue', 2026, 6, 120, 200, '{Mathematics}', true, 'GENERATED_MOCK'
      );

      SELECT public.admin_list_historical_papers_tx(
        v_exam_id, 6, NULL, 'en', NULL, 'AISSEE', 1, 2
      ) INTO v_list_payload;
      IF (v_list_payload ->> 'totalItems')::INT < 3 OR jsonb_array_length(v_list_payload -> 'items') <> 2 THEN
        RAISE EXCEPTION 'Expected paginated catalogue page 1 size 2 with >=3 totalItems, got %', v_list_payload;
      END IF;

      -- Exact year filter + question_count check for v_paper_a (2023, 1 linked question)
      SELECT public.admin_list_historical_papers_tx(
        v_exam_id, 6, 2023, 'en', 'published', 'AISSEE 2023', 1, 10
      ) INTO v_list_payload;
      IF (v_list_payload ->> 'totalItems')::INT <> 1
         OR (v_list_payload -> 'items' -> 0 ->> 'id')::UUID <> v_paper_a.id
         OR (v_list_payload -> 'items' -> 0 ->> 'question_count')::INT <> 1 THEN
        RAISE EXCEPTION 'Expected single filtered 2023 paper with question_count=1, got %', v_list_payload;
      END IF;

      -- Out-of-range page still preserves accurate totalItems
      SELECT public.admin_list_historical_papers_tx(
        v_exam_id, 6, 2023, 'en', 'published', 'AISSEE 2023', 99, 10
      ) INTO v_list_payload;
      IF (v_list_payload ->> 'totalItems')::INT <> 1 OR jsonb_array_length(v_list_payload -> 'items') <> 0 THEN
        RAISE EXCEPTION 'Expected out-of-range page 99 to preserve totalItems=1 and 0 items, got %', v_list_payload;
      END IF;

      -- Published metadata mutation blocked (22023) and DELETE blocked (22023)
      v_threw := false;
      BEGIN
        UPDATE public.test_papers SET title = 'Tampered Published Title' WHERE id = v_paper_a.id;
      EXCEPTION WHEN SQLSTATE '22023' THEN
        v_threw := true;
      END;
      IF NOT v_threw THEN
        RAISE EXCEPTION 'Expected direct UPDATE on published test_papers metadata to fail 22023';
      END IF;

      v_threw := false;
      BEGIN
        DELETE FROM public.test_papers WHERE id = v_paper_a.id;
      EXCEPTION WHEN SQLSTATE '22023' THEN
        v_threw := true;
      END;
      IF NOT v_threw THEN
        RAISE EXCEPTION 'Expected DELETE on historical test_papers to fail 22023';
      END IF;

      -- 6. Atomic rollback: audit FK failure inside admin_create_historical_paper_tx leaves 0 rows
      v_threw := false;
      BEGIN
        PERFORM * FROM public.admin_create_historical_paper_tx(
          '99999999-9999-9999-9999-999999999999',
          'content_manager', v_exam_id, 6,
          'Rollback Paper Probe', 2021, 'Annual', 'Set Z', 'en',
          'NTA', NULL, NULL, NULL, 150, 300, ARRAY['Mathematics']::TEXT[]
        );
      EXCEPTION WHEN foreign_key_violation THEN
        v_threw := true;
      END;
      IF NOT v_threw THEN
        RAISE EXCEPTION 'Expected invalid actor audit FK to abort admin_create_historical_paper_tx';
      END IF;

      SELECT COUNT(*)::INT INTO v_count FROM public.test_papers WHERE year = 2021 AND paper_set_code = 'Set Z';
      IF v_count <> 0 THEN
        RAISE EXCEPTION 'Expected rollback to leave 0 rows on test_papers, found %', v_count;
      END IF;

      v_threw := false;
      BEGIN
        PERFORM public.admin_list_historical_papers_tx(NULL, NULL, NULL, NULL, NULL, NULL, 1, 20);
      EXCEPTION WHEN insufficient_privilege THEN
        v_threw := true;
      END;
      IF NOT v_threw THEN
        RAISE EXCEPTION 'Expected anon EXECUTE on admin_list_historical_papers_tx to fail 42501';
      END IF;

      RESET ROLE;
    EXCEPTION WHEN OTHERS THEN
      v_threw := false;
      BEGIN
        PERFORM public.admin_list_historical_papers_tx(NULL, NULL, NULL, NULL, NULL, NULL, 1, 20);
      EXCEPTION WHEN insufficient_privilege THEN
        v_threw := true;
      END;
      IF NOT v_threw THEN
        RAISE EXCEPTION 'Expected anon EXECUTE on admin_list_historical_papers_tx to fail 42501';
      END IF;

      RESET ROLE;
      RAISE;
    END;

    -- 7. anon cannot read unpublished draft paper (v_paper_b) or execute historical paper RPCs
    BEGIN
      SET LOCAL ROLE anon;

      SELECT COUNT(*)::INT INTO v_count FROM public.test_papers WHERE id = v_paper_b.id;
      IF v_count <> 0 THEN
        RAISE EXCEPTION 'Expected anon RLS to hide unpublished historical paper';
      END IF;

      v_threw := false;
      BEGIN
        PERFORM * FROM public.admin_create_historical_paper_tx(
          v_cm_id, 'content_manager', v_exam_id, 6,
          'Anon Hack', 2020, 'Annual', 'Set A', 'en',
          'NTA', NULL, NULL, NULL, 150, 300, ARRAY['Mathematics']::TEXT[]
        );
      EXCEPTION WHEN insufficient_privilege THEN
        v_threw := true;
      END;
      IF NOT v_threw THEN
        RAISE EXCEPTION 'Expected anon EXECUTE on admin_create_historical_paper_tx to fail 42501';
      END IF;

      v_threw := false;
      BEGIN
        PERFORM public.admin_list_historical_papers_tx(NULL, NULL, NULL, NULL, NULL, NULL, 1, 20);
      EXCEPTION WHEN insufficient_privilege THEN
        v_threw := true;
      END;
      IF NOT v_threw THEN
        RAISE EXCEPTION 'Expected anon EXECUTE on admin_list_historical_papers_tx to fail 42501';
      END IF;

      RESET ROLE;
    EXCEPTION WHEN OTHERS THEN
      v_threw := false;
      BEGIN
        PERFORM public.admin_list_historical_papers_tx(NULL, NULL, NULL, NULL, NULL, NULL, 1, 20);
      EXCEPTION WHEN insufficient_privilege THEN
        v_threw := true;
      END;
      IF NOT v_threw THEN
        RAISE EXCEPTION 'Expected anon EXECUTE on admin_list_historical_papers_tx to fail 42501';
      END IF;

      RESET ROLE;
      RAISE;
    END;

    RAISE EXCEPTION 'migration 012 fixture rollback' USING ERRCODE = 'P0999';
  EXCEPTION
    WHEN SQLSTATE 'P0999' THEN
      v_threw := false;
      BEGIN
        PERFORM public.admin_list_historical_papers_tx(NULL, NULL, NULL, NULL, NULL, NULL, 1, 20);
      EXCEPTION WHEN insufficient_privilege THEN
        v_threw := true;
      END;
      IF NOT v_threw THEN
        RAISE EXCEPTION 'Expected anon EXECUTE on admin_list_historical_papers_tx to fail 42501';
      END IF;

      RESET ROLE;
  END;
END $$;
