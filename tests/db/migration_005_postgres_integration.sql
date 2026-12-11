-- PostgreSQL 16 integration tests for 005_identity_and_consent_foundation.sql
-- Exercises real constraints, triggers, foreign keys, least-privilege anon/authenticated
-- denials, service_role access, and Stage B question/attempt privilege preservation.

DO $$
DECLARE
  v_guard_1 UUID := 'a5000000-0000-0000-0000-000000000001';
  v_stu_1 UUID := 'a5000000-0000-0000-0000-000000000002';
  v_stu_2 UUID := 'a5000000-0000-0000-0000-000000000003';
  v_threw BOOLEAN;
  v_sqlstate TEXT;
  v_count INT;
  v_token_hash TEXT := repeat('f', 64);
  v_pin_hash TEXT := '$argon2id$v=19$m=19456,t=2,p=1$c2FsdHNhbHQ$aGFzaGhhc2hoYXNo';
  v_q1_id UUID := 'd0000000-0000-0000-0000-000000000001';
BEGIN
  -- ==========================================================================
  -- 1. Service-role / server population & multi-child + constraint checks
  -- ==========================================================================
  BEGIN
    SET LOCAL ROLE service_role;

    INSERT INTO public.profiles (id, account_type, auth_provider, external_subject_id, display_name, account_status)
    VALUES (v_guard_1, 'guardian', 'supabase_auth', 'ext-guard-1', 'Parent One', 'active');

    INSERT INTO public.profiles (id, account_type, auth_provider, external_subject_id, display_name, target_class, birth_year, account_status)
    VALUES
      (v_stu_1, 'student', 'local_pin', NULL, 'Child One', 6, 2015, 'pending_consent'),
      (v_stu_2, 'student', 'local_pin', NULL, 'Child Two', 9, 2012, 'active');

    -- Multi-child guardian links (1 -> 2)
    INSERT INTO public.user_roles (user_id, role, granted_by) VALUES
      (v_guard_1, 'guardian', v_guard_1),
      (v_stu_1, 'student', v_guard_1),
      (v_stu_2, 'student', v_guard_1);

    INSERT INTO public.guardian_student_links (guardian_user_id, student_user_id, relationship_label)
    VALUES
      (v_guard_1, v_stu_1, 'parent'),
      (v_guard_1, v_stu_2, 'legal_guardian');

    -- Consent record defaults legal_assurance_level to provisional_non_statutory
    INSERT INTO public.consent_records (
      student_user_id, guardian_user_id, consent_version, verification_method, consent_status
    ) VALUES (
      v_stu_1, v_guard_1, 'v1.0', 'email_possession_attestation', 'granted'
    );

    -- Credentials (normalized username + memory-hard hash format)
    INSERT INTO public.student_credentials (student_user_id, username, pin_hash)
    VALUES (v_stu_1, 'child.one', v_pin_hash);

    -- Auth sessions (guardian & student isolated)
    INSERT INTO public.auth_sessions (user_id, session_kind, token_hash, expires_at)
    VALUES
      (v_guard_1, 'guardian_web', repeat('g', 64), now() + interval '1 hour'),
      (v_stu_1, 'student_web', v_token_hash, now() + interval '2 hours');

    -- Audit event
    INSERT INTO public.account_recovery_events (
      target_user_id, actor_user_id, event_type, verification_context, metadata_json
    ) VALUES (
      v_stu_1, v_guard_1, 'CONSENT_GRANTED', 'email_possession_attestation', '{"channel":"web"}'::jsonb
    );

    RESET ROLE;
  EXCEPTION WHEN OTHERS THEN
    RESET ROLE;
    RAISE;
  END;

  -- ==========================================================================
  -- 2. Constraint & Trigger Enforcement (Negative Cases)
  -- ==========================================================================
  -- 2a. Duplicate username rejected (23505)
  v_threw := false;
  BEGIN
    INSERT INTO public.student_credentials (student_user_id, username, pin_hash)
    VALUES (v_stu_2, 'child.one', v_pin_hash);
  EXCEPTION WHEN unique_violation THEN
    v_threw := true;
  END;
  IF NOT v_threw THEN
    RAISE EXCEPTION 'Expected duplicate username on student_credentials to fail with unique_violation';
  END IF;

  -- 2b. Duplicate user role rejected (23505)
  v_threw := false;
  BEGIN
    INSERT INTO public.user_roles (user_id, role) VALUES (v_guard_1, 'guardian');
  EXCEPTION WHEN unique_violation THEN
    v_threw := true;
  END;
  IF NOT v_threw THEN
    RAISE EXCEPTION 'Expected duplicate (user_id, role) to fail with unique_violation';
  END IF;

  -- 2c. Plaintext PIN rejected by check constraint (23514)
  v_threw := false;
  BEGIN
    INSERT INTO public.student_credentials (student_user_id, username, pin_hash)
    VALUES (v_stu_2, 'child.two', '482915');
  EXCEPTION WHEN check_violation THEN
    v_threw := true;
  END;
  IF NOT v_threw THEN
    RAISE EXCEPTION 'Expected plaintext PIN insert into student_credentials to fail with check_violation';
  END IF;

  -- 2d. email_possession_attestation claiming statutory_dpdp_verified rejected (23514)
  v_threw := false;
  BEGIN
    INSERT INTO public.consent_records (
      student_user_id, guardian_user_id, consent_version, verification_method, legal_assurance_level
    ) VALUES (
      v_stu_2, v_guard_1, 'v1.0', 'email_possession_attestation', 'statutory_dpdp_verified'
    );
  EXCEPTION WHEN check_violation THEN
    v_threw := true;
  END;
  IF NOT v_threw THEN
    RAISE EXCEPTION 'Expected email_possession_attestation with statutory_dpdp_verified to fail check_violation';
  END IF;

  -- 2e. Self-linking and student-to-student links rejected (23514)
  v_threw := false;
  BEGIN
    INSERT INTO public.guardian_student_links (guardian_user_id, student_user_id, relationship_label)
    VALUES (v_stu_1, v_stu_1, 'parent');
  EXCEPTION WHEN check_violation THEN
    v_threw := true;
  END;
  IF NOT v_threw THEN
    RAISE EXCEPTION 'Expected self-link to fail check_violation';
  END IF;

  v_threw := false;
  BEGIN
    INSERT INTO public.guardian_student_links (guardian_user_id, student_user_id, relationship_label)
    VALUES (v_stu_1, v_stu_2, 'parent');
  EXCEPTION WHEN check_violation THEN
    v_threw := true;
  END;
  IF NOT v_threw THEN
    RAISE EXCEPTION 'Expected student-to-student link to fail check_violation';
  END IF;

  -- 2f. Session kind / account type mismatch rejected (23514)
  v_threw := false;
  BEGIN
    INSERT INTO public.auth_sessions (user_id, session_kind, token_hash, expires_at)
    VALUES (v_guard_1, 'student_web', repeat('x', 64), now() + interval '1 hour');
  EXCEPTION WHEN check_violation THEN
    v_threw := true;
  END;
  IF NOT v_threw THEN
    RAISE EXCEPTION 'Expected guardian account creating student_web session to fail';
  END IF;

  -- 2g. Foreign key violation rejected (23503)
  v_threw := false;
  BEGIN
    INSERT INTO public.auth_sessions (user_id, session_kind, token_hash, expires_at)
    VALUES ('99999999-9999-9999-9999-999999999999', 'student_web', repeat('y', 64), now() + interval '1 hour');
  EXCEPTION WHEN foreign_key_violation THEN
    v_threw := true;
  END;
  IF NOT v_threw THEN
    RAISE EXCEPTION 'Expected invalid profile FK in auth_sessions to fail with foreign_key_violation';
  END IF;

  -- 2h. Secret keys rejected in recovery metadata & append-only update rejected
  v_threw := false;
  BEGIN
    INSERT INTO public.account_recovery_events (
      target_user_id, actor_user_id, event_type, metadata_json
    ) VALUES (
      v_stu_1, v_guard_1, 'PIN_RESET', '{"pin":"482915"}'::jsonb
    );
  EXCEPTION WHEN check_violation THEN
    v_threw := true;
  END;
  IF NOT v_threw THEN
    RAISE EXCEPTION 'Expected raw PIN in account_recovery_events.metadata_json to fail check_violation';
  END IF;

  v_threw := false;
  BEGIN
    UPDATE public.account_recovery_events SET verification_context = 'tampered' WHERE target_user_id = v_stu_1;
  EXCEPTION WHEN object_not_in_prerequisite_state THEN
    v_threw := true;
  END;
  IF NOT v_threw THEN
    RAISE EXCEPTION 'Expected UPDATE on append-only account_recovery_events to fail';
  END IF;

  -- ==========================================================================
  -- 3. Role Privilege Enforcement: anon & authenticated blocked; Stage B intact
  -- ==========================================================================
  BEGIN
    SET LOCAL ROLE anon;

    v_threw := false;
    BEGIN PERFORM id FROM public.profiles LIMIT 1;
    EXCEPTION WHEN insufficient_privilege THEN
      GET STACKED DIAGNOSTICS v_sqlstate = RETURNED_SQLSTATE;
      IF v_sqlstate = '42501' THEN v_threw := true; END IF;
    END;
    IF NOT v_threw THEN RAISE EXCEPTION 'Expected anon SELECT on profiles to fail with 42501'; END IF;

    v_threw := false;
    BEGIN PERFORM id FROM public.profiles LIMIT 1;
    EXCEPTION WHEN insufficient_privilege THEN v_threw := true;
    END;
    IF NOT v_threw THEN RAISE EXCEPTION 'Expected authenticated SELECT on profiles to fail'; END IF;

    v_threw := false;
    BEGIN PERFORM id FROM public.user_roles LIMIT 1;
    EXCEPTION WHEN insufficient_privilege THEN v_threw := true;
    END;
    IF NOT v_threw THEN RAISE EXCEPTION 'Expected authenticated SELECT on user_roles to fail'; END IF;

    v_threw := false;
    BEGIN PERFORM id FROM public.consent_records LIMIT 1;
    EXCEPTION WHEN insufficient_privilege THEN v_threw := true;
    END;
    IF NOT v_threw THEN RAISE EXCEPTION 'Expected authenticated SELECT on consent_records to fail'; END IF;

    v_threw := false;
    BEGIN PERFORM student_user_id FROM public.student_credentials LIMIT 1;
    EXCEPTION WHEN insufficient_privilege THEN v_threw := true;
    END;
    IF NOT v_threw THEN RAISE EXCEPTION 'Expected anon SELECT on student_credentials to fail'; END IF;

    v_threw := false;
    BEGIN PERFORM id FROM public.auth_sessions LIMIT 1;
    EXCEPTION WHEN insufficient_privilege THEN v_threw := true;
    END;
    IF NOT v_threw THEN RAISE EXCEPTION 'Expected anon SELECT on auth_sessions to fail'; END IF;

    v_threw := false;
    BEGIN PERFORM id FROM public.consent_records LIMIT 1;
    EXCEPTION WHEN insufficient_privilege THEN v_threw := true;
    END;
    IF NOT v_threw THEN RAISE EXCEPTION 'Expected anon SELECT on consent_records to fail'; END IF;

    -- Confirm Stage B on questions still blocks correct_option for anon
    v_threw := false;
    BEGIN PERFORM correct_option FROM public.questions WHERE id = v_q1_id;
    EXCEPTION WHEN insufficient_privilege THEN v_threw := true;
    END;
    IF NOT v_threw THEN RAISE EXCEPTION 'Expected Stage B anon correct_option block to remain intact'; END IF;

    RESET ROLE;
  EXCEPTION WHEN OTHERS THEN
    RESET ROLE;
    RAISE;
  END;

  BEGIN
    PERFORM set_config('request.jwt.claim.sub', v_stu_1::text, true);
    SET LOCAL ROLE authenticated;

    v_threw := false;
    BEGIN PERFORM id FROM public.profiles LIMIT 1;
    EXCEPTION WHEN insufficient_privilege THEN v_threw := true;
    END;
    IF NOT v_threw THEN RAISE EXCEPTION 'Expected authenticated SELECT on profiles to fail'; END IF;

    v_threw := false;
    BEGIN PERFORM id FROM public.user_roles LIMIT 1;
    EXCEPTION WHEN insufficient_privilege THEN v_threw := true;
    END;
    IF NOT v_threw THEN RAISE EXCEPTION 'Expected authenticated SELECT on user_roles to fail'; END IF;

    v_threw := false;
    BEGIN PERFORM id FROM public.consent_records LIMIT 1;
    EXCEPTION WHEN insufficient_privilege THEN v_threw := true;
    END;
    IF NOT v_threw THEN RAISE EXCEPTION 'Expected authenticated SELECT on consent_records to fail'; END IF;

    v_threw := false;
    BEGIN PERFORM student_user_id FROM public.student_credentials LIMIT 1;
    EXCEPTION WHEN insufficient_privilege THEN v_threw := true;
    END;
    IF NOT v_threw THEN RAISE EXCEPTION 'Expected authenticated SELECT on student_credentials to fail'; END IF;

    v_threw := false;
    BEGIN PERFORM id FROM public.auth_sessions LIMIT 1;
    EXCEPTION WHEN insufficient_privilege THEN v_threw := true;
    END;
    IF NOT v_threw THEN RAISE EXCEPTION 'Expected authenticated SELECT on auth_sessions to fail'; END IF;

    v_threw := false;
    BEGIN PERFORM id FROM public.guardian_student_links LIMIT 1;
    EXCEPTION WHEN insufficient_privilege THEN v_threw := true;
    END;
    IF NOT v_threw THEN RAISE EXCEPTION 'Expected authenticated SELECT on guardian_student_links to fail'; END IF;

    v_threw := false;
    BEGIN PERFORM id FROM public.account_recovery_events LIMIT 1;
    EXCEPTION WHEN insufficient_privilege THEN v_threw := true;
    END;
    IF NOT v_threw THEN RAISE EXCEPTION 'Expected authenticated SELECT on account_recovery_events to fail'; END IF;

    -- Confirm Stage B on user_attempts DELETE still denied for authenticated
    v_threw := false;
    BEGIN DELETE FROM public.user_attempts WHERE user_id = v_stu_1;
    EXCEPTION WHEN insufficient_privilege THEN v_threw := true;
    END;
    IF NOT v_threw THEN RAISE EXCEPTION 'Expected Stage B authenticated DELETE on user_attempts to fail'; END IF;

    RESET ROLE;
    PERFORM set_config('request.jwt.claim.sub', '', true);
  EXCEPTION WHEN OTHERS THEN
    RESET ROLE;
    PERFORM set_config('request.jwt.claim.sub', '', true);
    RAISE;
  END;

  -- Clean up test rows in reverse dependency order so rollback-guard verification tests remain isolated
  DELETE FROM public.auth_sessions WHERE user_id IN (v_guard_1, v_stu_1, v_stu_2);
  DELETE FROM public.consent_records WHERE student_user_id IN (v_stu_1, v_stu_2);
  DELETE FROM public.guardian_student_links WHERE guardian_user_id = v_guard_1;
  DELETE FROM public.student_credentials WHERE student_user_id IN (v_stu_1, v_stu_2);
  DELETE FROM public.user_roles WHERE user_id IN (v_guard_1, v_stu_1, v_stu_2);
  -- account_recovery_events trigger blocks UPDATE/DELETE directly; keep table non-empty in exam_portal_test
  -- so CI can also verify migration 005 non-destructive rollback refuses when live data exists!
END $$;
