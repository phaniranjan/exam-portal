-- PostgreSQL 16 integration tests for 005_identity_and_consent_foundation.sql
-- Exercises real constraints, triggers, foreign keys, profile account_type immutability,
-- recursive JSONB secret-key rejection, least-privilege anon/authenticated denials,
-- service_role access, and Stage B question/attempt privilege preservation.

DO $$
DECLARE
  v_guard_1 UUID := 'a5000000-0000-0000-0000-000000000001';
  v_stu_1 UUID := 'a5000000-0000-0000-0000-000000000002';
  v_stu_2 UUID := 'a5000000-0000-0000-0000-000000000003';
  v_staff_1 UUID := 'a5000000-0000-0000-0000-000000000004';
  v_missing_id UUID := '99999999-9999-9999-9999-999999999999';
  v_threw BOOLEAN;
  v_sqlstate TEXT;
  v_pin_hash TEXT := '$argon2id$v=19$m=19456,t=2,p=1$c2FsdHNhbHQ$aGFzaGhhc2hoYXNo';
  v_token_hash TEXT := repeat('f', 64);
  v_q1_id UUID := 'd0000000-0000-0000-0000-000000000001';
  v_bad_payload JSONB;
  v_bad_payloads JSONB[] := ARRAY[
    '{"PIN":"482915"}'::jsonb,
    '{"rawPin":"482915"}'::jsonb,
    '{"raw_pin":"482915"}'::jsonb,
    '{"pinHash":"$argon2id$..."}'::jsonb,
    '{"passwordMaterial":"abc"}'::jsonb,
    '{"OTP_Code":"123456"}'::jsonb,
    '{"nested":{"accessToken":"tok-val"}}'::jsonb,
    '{"nested":{"refresh_token":"ref-val"}}'::jsonb,
    '{"events":[{"step":1},{"details":[{"rawSessionToken":"sess-val"}]}]}'::jsonb,
    '{"events":[{"credentialHash":"hash-val"}]}'::jsonb
  ];
BEGIN
  -- ==========================================================================
  -- 1. Service-role population & valid non-secret metadata
  -- ==========================================================================
  BEGIN
    SET LOCAL ROLE service_role;

    INSERT INTO public.profiles (id, account_type, auth_provider, external_subject_id, display_name, account_status)
    VALUES
      (v_guard_1, 'guardian', 'supabase_auth', 'ext-guard-1', 'Parent One', 'active'),
      (v_staff_1, 'staff', 'supabase_auth', 'ext-staff-1', 'Reviewer One', 'active');

    INSERT INTO public.profiles (id, account_type, auth_provider, external_subject_id, display_name, target_class, birth_year, account_status)
    VALUES
      (v_stu_1, 'student', 'local_pin', NULL, 'Child One', 6, 2015, 'pending_consent'),
      (v_stu_2, 'student', 'local_pin', NULL, 'Child Two', 9, 2012, 'active');

    INSERT INTO public.user_roles (user_id, role, granted_by) VALUES
      (v_guard_1, 'guardian', v_guard_1),
      (v_stu_1, 'student', v_guard_1),
      (v_stu_2, 'student', v_guard_1);

    -- 1 Guardian -> 2 Children
    INSERT INTO public.guardian_student_links (guardian_user_id, student_user_id, relationship_label)
    VALUES
      (v_guard_1, v_stu_1, 'parent'),
      (v_guard_1, v_stu_2, 'legal_guardian');

    -- Valid non-secret metadata including nested array and benign "opinion" substring
    INSERT INTO public.consent_records (
      student_user_id, guardian_user_id, consent_version, verification_method, consent_status, evidence_metadata_json
    ) VALUES (
      v_stu_1, v_guard_1, 'v1.0', 'email_possession_attestation', 'granted',
      '{"channel":"web","opinion":"verified_parent_request","trail":[{"step":"email_ok","sessionId":"sess-id-1"}]}'::jsonb
    );

    INSERT INTO public.student_credentials (student_user_id, username, pin_hash)
    VALUES (v_stu_1, 'child.one', v_pin_hash);

    INSERT INTO public.auth_sessions (user_id, session_kind, token_hash, expires_at)
    VALUES
      (v_guard_1, 'guardian_web', repeat('g', 64), now() + interval '1 hour'),
      (v_stu_1, 'student_web', v_token_hash, now() + interval '2 hours');

    INSERT INTO public.account_recovery_events (
      target_user_id, actor_user_id, event_type, verification_context, metadata_json
    ) VALUES (
      v_stu_1, v_guard_1, 'CONSENT_GRANTED', 'email_possession_attestation',
      '{"channel":"web","deviceLabel":"Desktop","steps":[{"status":"recorded"}]}'::jsonb
    );

    RESET ROLE;
  EXCEPTION WHEN OTHERS THEN
    RESET ROLE;
    RAISE;
  END;

  -- ==========================================================================
  -- 2. Account-Type Integrity & Immutability Negative Tests (All Dependent Tables)
  -- ==========================================================================
  -- 2a. Profile account_type mutation blocked (22023)
  v_threw := false;
  BEGIN
    UPDATE public.profiles SET account_type = 'student' WHERE id = v_guard_1;
  EXCEPTION WHEN invalid_parameter_value THEN
    v_threw := true;
  END;
  IF NOT v_threw THEN
    RAISE EXCEPTION 'Expected mutating profiles.account_type from guardian to student to fail';
  END IF;

  v_threw := false;
  BEGIN
    UPDATE public.profiles SET account_type = 'guardian' WHERE id = v_stu_1;
  EXCEPTION WHEN invalid_parameter_value THEN
    v_threw := true;
  END;
  IF NOT v_threw THEN
    RAISE EXCEPTION 'Expected mutating profiles.account_type from student to guardian to fail';
  END IF;

  -- 2b. guardian_student_links rejects non-guardian as guardian & non-student as student
  v_threw := false;
  BEGIN
    INSERT INTO public.guardian_student_links (guardian_user_id, student_user_id, relationship_label)
    VALUES (v_stu_1, v_stu_2, 'parent');
  EXCEPTION WHEN check_violation THEN v_threw := true;
  END;
  IF NOT v_threw THEN RAISE EXCEPTION 'Expected student acting as guardian in link to fail'; END IF;

  v_threw := false;
  BEGIN
    INSERT INTO public.guardian_student_links (guardian_user_id, student_user_id, relationship_label)
    VALUES (v_guard_1, v_staff_1, 'parent');
  EXCEPTION WHEN check_violation THEN v_threw := true;
  END;
  IF NOT v_threw THEN RAISE EXCEPTION 'Expected staff acting as student in link to fail'; END IF;

  v_threw := false;
  BEGIN
    UPDATE public.guardian_student_links SET student_user_id = v_stu_2 WHERE guardian_user_id = v_guard_1 AND student_user_id = v_stu_1;
  EXCEPTION WHEN invalid_parameter_value THEN v_threw := true;
  END;
  IF NOT v_threw THEN RAISE EXCEPTION 'Expected immutable student_user_id mutation on guardian_student_links to fail'; END IF;

  -- 2c. consent_records rejects wrong guardian_user_id / student_user_id types
  v_threw := false;
  BEGIN
    INSERT INTO public.consent_records (student_user_id, guardian_user_id, consent_version, verification_method)
    VALUES (v_stu_2, v_staff_1, 'v1.0', 'email_possession_attestation');
  EXCEPTION WHEN check_violation THEN v_threw := true;
  END;
  IF NOT v_threw THEN RAISE EXCEPTION 'Expected staff as consent guardian_user_id to fail'; END IF;

  v_threw := false;
  BEGIN
    INSERT INTO public.consent_records (student_user_id, guardian_user_id, consent_version, verification_method)
    VALUES (v_guard_1, v_staff_1, 'v1.0', 'email_possession_attestation');
  EXCEPTION WHEN check_violation THEN v_threw := true;
  END;
  IF NOT v_threw THEN RAISE EXCEPTION 'Expected guardian as consent student_user_id to fail'; END IF;

  -- 2d. student_credentials rejects guardian & staff profiles + student_user_id reassignment
  v_threw := false;
  BEGIN
    INSERT INTO public.student_credentials (student_user_id, username, pin_hash)
    VALUES (v_guard_1, 'guard.cred', v_pin_hash);
  EXCEPTION WHEN check_violation THEN v_threw := true;
  END;
  IF NOT v_threw THEN RAISE EXCEPTION 'Expected guardian in student_credentials to fail'; END IF;

  v_threw := false;
  BEGIN
    INSERT INTO public.student_credentials (student_user_id, username, pin_hash)
    VALUES (v_staff_1, 'staff.cred', v_pin_hash);
  EXCEPTION WHEN check_violation THEN v_threw := true;
  END;
  IF NOT v_threw THEN RAISE EXCEPTION 'Expected staff in student_credentials to fail'; END IF;

  v_threw := false;
  BEGIN
    UPDATE public.student_credentials SET student_user_id = v_stu_2 WHERE student_user_id = v_stu_1;
  EXCEPTION WHEN invalid_parameter_value THEN v_threw := true;
  END;
  IF NOT v_threw THEN RAISE EXCEPTION 'Expected student_user_id reassignment on student_credentials to fail'; END IF;

  -- 2e. auth_sessions rejects session_kind / account_type mismatches for guardian, student, staff
  v_threw := false;
  BEGIN
    INSERT INTO public.auth_sessions (user_id, session_kind, token_hash, expires_at)
    VALUES (v_guard_1, 'student_web', repeat('a', 64), now() + interval '1 hour');
  EXCEPTION WHEN check_violation THEN v_threw := true;
  END;
  IF NOT v_threw THEN RAISE EXCEPTION 'Expected guardian with student_web session to fail'; END IF;

  v_threw := false;
  BEGIN
    INSERT INTO public.auth_sessions (user_id, session_kind, token_hash, expires_at)
    VALUES (v_stu_1, 'guardian_web', repeat('b', 64), now() + interval '1 hour');
  EXCEPTION WHEN check_violation THEN v_threw := true;
  END;
  IF NOT v_threw THEN RAISE EXCEPTION 'Expected student with guardian_web session to fail'; END IF;

  v_threw := false;
  BEGIN
    INSERT INTO public.auth_sessions (user_id, session_kind, token_hash, expires_at)
    VALUES (v_staff_1, 'student_mobile_future', repeat('c', 64), now() + interval '1 hour');
  EXCEPTION WHEN check_violation THEN v_threw := true;
  END;
  IF NOT v_threw THEN RAISE EXCEPTION 'Expected staff with student_mobile_future session to fail'; END IF;

  -- 2f. Foreign key violations (23503) across dependent tables for missing parent profiles
  v_threw := false;
  BEGIN
    INSERT INTO public.guardian_student_links (guardian_user_id, student_user_id, relationship_label)
    VALUES (v_missing_id, v_stu_2, 'parent');
  EXCEPTION WHEN foreign_key_violation THEN v_threw := true;
  END;
  IF NOT v_threw THEN RAISE EXCEPTION 'Expected missing FK in guardian_student_links to fail with 23503'; END IF;

  v_threw := false;
  BEGIN
    INSERT INTO public.consent_records (student_user_id, guardian_user_id, consent_version, verification_method)
    VALUES (v_missing_id, v_guard_1, 'v1.0', 'email_possession_attestation');
  EXCEPTION WHEN foreign_key_violation THEN v_threw := true;
  END;
  IF NOT v_threw THEN RAISE EXCEPTION 'Expected missing FK in consent_records to fail with 23503'; END IF;

  v_threw := false;
  BEGIN
    INSERT INTO public.student_credentials (student_user_id, username, pin_hash)
    VALUES (v_missing_id, 'missing.stu', v_pin_hash);
  EXCEPTION WHEN foreign_key_violation THEN v_threw := true;
  END;
  IF NOT v_threw THEN RAISE EXCEPTION 'Expected missing FK in student_credentials to fail with 23503'; END IF;

  v_threw := false;
  BEGIN
    INSERT INTO public.auth_sessions (user_id, session_kind, token_hash, expires_at)
    VALUES (v_missing_id, 'student_web', repeat('y', 64), now() + interval '1 hour');
  EXCEPTION WHEN foreign_key_violation THEN v_threw := true;
  END;
  IF NOT v_threw THEN RAISE EXCEPTION 'Expected missing FK in auth_sessions to fail with 23503'; END IF;

  -- 2g. Direct uniqueness & PIN/consent checks
  v_threw := false;
  BEGIN
    INSERT INTO public.student_credentials (student_user_id, username, pin_hash)
    VALUES (v_stu_2, 'child.one', v_pin_hash);
  EXCEPTION WHEN unique_violation THEN v_threw := true;
  END;
  IF NOT v_threw THEN RAISE EXCEPTION 'Expected duplicate username to fail with unique_violation'; END IF;

  v_threw := false;
  BEGIN
    INSERT INTO public.user_roles (user_id, role) VALUES (v_guard_1, 'guardian');
  EXCEPTION WHEN unique_violation THEN v_threw := true;
  END;
  IF NOT v_threw THEN RAISE EXCEPTION 'Expected duplicate role to fail with unique_violation'; END IF;

  v_threw := false;
  BEGIN
    INSERT INTO public.student_credentials (student_user_id, username, pin_hash)
    VALUES (v_stu_2, 'child.two', '482915');
  EXCEPTION WHEN check_violation THEN v_threw := true;
  END;
  IF NOT v_threw THEN RAISE EXCEPTION 'Expected plaintext PIN to fail check_violation'; END IF;

  v_threw := false;
  BEGIN
    INSERT INTO public.consent_records (
      student_user_id, guardian_user_id, consent_version, verification_method, legal_assurance_level
    ) VALUES (
      v_stu_2, v_guard_1, 'v1.0', 'email_possession_attestation', 'statutory_dpdp_verified'
    );
  EXCEPTION WHEN check_violation THEN v_threw := true;
  END;
  IF NOT v_threw THEN RAISE EXCEPTION 'Expected provisional consent claiming statutory assurance to fail'; END IF;

  -- ==========================================================================
  -- 3. Recursive JSONB Secret-Key Rejection (Both consent_records & recovery_events)
  -- ==========================================================================
  FOREACH v_bad_payload IN ARRAY v_bad_payloads LOOP
    v_threw := false;
    BEGIN
      INSERT INTO public.consent_records (
        student_user_id, guardian_user_id, consent_version, verification_method, evidence_metadata_json
      ) VALUES (
        v_stu_2, v_guard_1, 'v1.0', 'email_possession_attestation', v_bad_payload
      );
    EXCEPTION WHEN check_violation THEN
      v_threw := true;
    END;
    IF NOT v_threw THEN
      RAISE EXCEPTION 'Expected sensitive consent evidence metadata to fail check_violation';
    END IF;

    v_threw := false;
    BEGIN
      INSERT INTO public.account_recovery_events (
        target_user_id, actor_user_id, event_type, metadata_json
      ) VALUES (
        v_stu_1, v_guard_1, 'PIN_RESET', v_bad_payload
      );
    EXCEPTION WHEN check_violation THEN
      v_threw := true;
    END;
    IF NOT v_threw THEN
      RAISE EXCEPTION 'Expected sensitive recovery metadata to fail check_violation';
    END IF;
  END LOOP;

  -- Append-only check on account_recovery_events
  v_threw := false;
  BEGIN
    UPDATE public.account_recovery_events SET verification_context = 'tampered' WHERE target_user_id = v_stu_1;
  EXCEPTION WHEN object_not_in_prerequisite_state THEN v_threw := true;
  END;
  IF NOT v_threw THEN RAISE EXCEPTION 'Expected UPDATE on account_recovery_events to fail'; END IF;

  -- ==========================================================================
  -- 4. Role Privilege Enforcement: anon & authenticated blocked; Stage B intact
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

  -- Clean up non-append-only test rows; account_recovery_events & referenced profiles stay
  -- so CI's live-data rollback guard check on migration 005 continues to pass.
  DELETE FROM public.auth_sessions WHERE user_id IN (v_guard_1, v_stu_1, v_stu_2);
  DELETE FROM public.consent_records WHERE student_user_id IN (v_stu_1, v_stu_2);
  DELETE FROM public.guardian_student_links WHERE guardian_user_id = v_guard_1;
  DELETE FROM public.student_credentials WHERE student_user_id IN (v_stu_1, v_stu_2);
  DELETE FROM public.user_roles WHERE user_id IN (v_guard_1, v_stu_1, v_stu_2);
END $$;
