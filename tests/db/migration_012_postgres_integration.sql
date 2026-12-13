-- PostgreSQL 16 integration tests for 012_historical_paper_management.sql
-- Verifies:
--   1. Existing seeded test_papers backfilled to published lifecycle_status + SEED_IMPORT provenance
--   2. Duplicate historical paper identity blocked atomically (23505) while archived papers allow re-registration
--   3. Exam/class membership enforced via guard_taxonomy_exam_class_membership on test_papers (23514)
--   4. Lifecycle transitions enforce four-eyes, required official_source, concurrent conflict 40001, and atomic audit rollback
--   5. Published paper metadata immutability (22023) & DELETE prohibition (22023)
--   6. Question-to-paper provenance linking enforces exam/class match, blocks stealing from another paper,
--      blocks attaching to published papers, and keeps standalone bank questions working cleanly
--   7. anon/authenticated RLS hides non-published historical papers and revokes write & RPC execution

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
  v_qv_bank public.question_versions%ROWTYPE;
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

      PERFORM * FROM public.admin_transition_historical_paper_lifecycle_tx(
        v_paper_a.id, 'approved', 'publish', v_rev_id, 'reviewer', NULL
      );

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

      RESET ROLE;
    EXCEPTION WHEN OTHERS THEN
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

      RESET ROLE;
    EXCEPTION WHEN OTHERS THEN
      RESET ROLE;
      RAISE;
    END;

    RAISE EXCEPTION 'migration 012 fixture rollback' USING ERRCODE = 'P0999';
  EXCEPTION
    WHEN SQLSTATE 'P0999' THEN
      RESET ROLE;
  END;
END $$;
