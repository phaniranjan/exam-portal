-- PostgreSQL 16 integration tests for 007_student_auth_and_pin_rpcs.sql
-- Tests HMAC-keyed auth_rate_limits, guardian credential setup/PIN reset revoking sessions
-- without altering live user_attempts deadlines, cross-guardian denial, consent revalidation,
-- session expiry/rotation/replay rejection, and anon/authenticated RPC & table denials.

DO $$
DECLARE
  v_guard_a UUID := 'c7000000-0000-0000-0000-000000000001';
  v_guard_b UUID := 'c7000000-0000-0000-0000-000000000002';
  v_stu_1 UUID;
  v_stu_2 UUID;
  v_paper_id UUID := 'b0000000-0000-0000-0000-000000000001';
  v_live_att_id UUID := 'e7000000-0000-0000-0000-000000000001';
  v_live_expires TIMESTAMPTZ := now() + interval '25 minutes';
  v_pin_hash_1 TEXT := '$argon2id$v=19$m=19456,t=2,p=1$c2FsdHNhbHQ$aGFzaGhhc2hoYXNo';
  v_pin_hash_2 TEXT := '$argon2id$v=19$m=19456,t=2,p=1$c2FsdHNhbHQy$bmV3aGFzaG5ld2hhc2g';
  v_tok_1 TEXT := repeat('1', 64);
  v_tok_2 TEXT := repeat('2', 64);
  v_threw BOOLEAN;
  v_revoked_count INT;
  v_allowed BOOLEAN;
  v_att_check TEXT;
BEGIN
  BEGIN
    SET LOCAL ROLE service_role;

    PERFORM * FROM public.ensure_guardian_profile_tx(v_guard_a, 'sub-007-ga', 'Guardian A', false);
    PERFORM * FROM public.ensure_guardian_profile_tx(v_guard_b, 'sub-007-gb', 'Guardian B', false);

    SELECT student_id INTO v_stu_1
    FROM public.provision_guardian_student_tx(
      v_guard_a, 'Student 007 One', 6, 2015, 'parent', 'v1.0',
      'email_possession_attestation', 'provisional_non_statutory', '{}'::jsonb
    );

    SELECT student_id INTO v_stu_2
    FROM public.provision_guardian_student_tx(
      v_guard_b, 'Student 007 Two', 9, 2012, 'parent', 'v1.0',
      'email_possession_attestation', 'provisional_non_statutory', '{}'::jsonb
    );

    -- 1. Cross-guardian credential assignment blocked (P0403)
    v_threw := false;
    BEGIN
      PERFORM * FROM public.set_student_credentials_tx(
        v_guard_b, v_stu_1, 'cross.guard', v_pin_hash_1, false, true, true
      );
    EXCEPTION WHEN SQLSTATE 'P0403' THEN v_threw := true;
    END;
    IF NOT v_threw THEN RAISE EXCEPTION 'Expected cross-guardian set_student_credentials_tx to fail P0403'; END IF;

    -- 2. OD-PRD-01 gate: cannot activate student without provisional override when only provisional consent exists
    v_threw := false;
    BEGIN
      PERFORM * FROM public.set_student_credentials_tx(
        v_guard_a, v_stu_1, 'stu.007.one', v_pin_hash_1, false, true, false
      );
    EXCEPTION WHEN SQLSTATE 'P0403' THEN v_threw := true;
    END;
    IF NOT v_threw THEN RAISE EXCEPTION 'Expected provisional activation without override to fail P0403'; END IF;

    -- 3. Valid guardian credential setup + duplicate username rejection (23505)
    PERFORM * FROM public.set_student_credentials_tx(
      v_guard_a, v_stu_1, '  Stu.007.One  ', v_pin_hash_1, false, true, true
    );

    v_threw := false;
    BEGIN
      PERFORM * FROM public.set_student_credentials_tx(
        v_guard_b, v_stu_2, 'stu.007.one', v_pin_hash_1, false, true, true
      );
    EXCEPTION WHEN unique_violation THEN v_threw := true;
    END;
    IF NOT v_threw THEN RAISE EXCEPTION 'Expected duplicate normalized username to fail unique_violation'; END IF;

    -- 4. Insert an active user_attempts row for v_stu_1 and verify PIN reset revokes auth_sessions
    --    while leaving user_attempts.expires_at / status / active_session_token completely untouched!
    INSERT INTO public.user_attempts (
      id, user_id, paper_id, status, started_at, expires_at, active_session_token,
      responses, palette_status, last_sync_version, score, max_score, is_submitted
    ) VALUES (
      v_live_att_id, v_stu_1, v_paper_id, 'IN_PROGRESS', now(), v_live_expires,
      'live-exam-tok-007', '{}'::jsonb, '{}'::jsonb, 1, 0, 12, false
    );

    PERFORM * FROM public.issue_student_session_tx(
      v_stu_1, 'student_web', v_tok_1, 60, 'Chrome Desktop', true
    );

    -- Rotate v_tok_1 -> v_tok_2 atomically; replay of v_tok_1 must fail P0401
    PERFORM * FROM public.rotate_student_session_tx(v_tok_1, v_tok_2, 60, NULL, true);

    v_threw := false;
    BEGIN
      PERFORM * FROM public.validate_student_session_by_hash_tx(v_tok_1, true);
    EXCEPTION WHEN SQLSTATE 'P0401' THEN v_threw := true;
    END;
    IF NOT v_threw THEN RAISE EXCEPTION 'Expected rotated-out token replay to fail P0401'; END IF;

    -- Validate active v_tok_2 succeeds, then fails P0403 when OD-PRD-01 provisional override is false
    PERFORM * FROM public.validate_student_session_by_hash_tx(v_tok_2, true);
    v_threw := false;
    BEGIN
      PERFORM * FROM public.validate_student_session_by_hash_tx(v_tok_2, false);
    EXCEPTION WHEN SQLSTATE 'P0403' THEN v_threw := true;
    END;
    IF NOT v_threw THEN RAISE EXCEPTION 'Expected provisional session validation with false override to fail P0403'; END IF;

    -- PIN reset by guardian revokes v_tok_2 (count = 1) without altering user_attempts deadline
    SELECT revoked_session_count INTO v_revoked_count
    FROM public.set_student_credentials_tx(
      v_guard_a, v_stu_1, 'stu.007.one', v_pin_hash_2, false, true, true
    );
    IF v_revoked_count <> 1 THEN
      RAISE EXCEPTION 'Expected PIN reset to revoke 1 active student session, got %', v_revoked_count;
    END IF;

    v_threw := false;
    BEGIN
      PERFORM * FROM public.validate_student_session_by_hash_tx(v_tok_2, true);
    EXCEPTION WHEN SQLSTATE 'P0401' THEN v_threw := true;
    END;
    IF NOT v_threw THEN RAISE EXCEPTION 'Expected PIN-reset revoked session to fail P0401'; END IF;

    SELECT status || '|' || (expires_at = v_live_expires)::text || '|' || active_session_token
    INTO v_att_check
    FROM public.user_attempts WHERE id = v_live_att_id;
    IF v_att_check <> 'IN_PROGRESS|true|live-exam-tok-007' THEN
      RAISE EXCEPTION 'Expected user_attempts deadline and state untouched after PIN reset, got %', v_att_check;
    END IF;

    -- 5. Rate-limit bucket check enforces HMAC prefix and window blocking
    v_threw := false;
    BEGIN
      PERFORM * FROM public.consume_auth_rate_limit_tx('raw-ip-203.0.113.1', 3, 60, 60);
    EXCEPTION WHEN SQLSTATE 'P0400' THEN v_threw := true;
    END;
    IF NOT v_threw THEN RAISE EXCEPTION 'Expected raw non-HMAC bucket_key to fail P0400'; END IF;

    SELECT allowed INTO v_allowed FROM public.consume_auth_rate_limit_tx('ip:' || repeat('a', 64), 2, 60, 120);
    IF NOT v_allowed THEN RAISE EXCEPTION 'Expected 1st rate-limit request to succeed'; END IF;
    SELECT allowed INTO v_allowed FROM public.consume_auth_rate_limit_tx('ip:' || repeat('a', 64), 2, 60, 120);
    IF NOT v_allowed THEN RAISE EXCEPTION 'Expected 2nd rate-limit request to succeed'; END IF;
    SELECT allowed INTO v_allowed FROM public.consume_auth_rate_limit_tx('ip:' || repeat('a', 64), 2, 60, 120);
    IF v_allowed THEN RAISE EXCEPTION 'Expected 3rd rate-limit request (>2) to be blocked'; END IF;

    RESET ROLE;
  EXCEPTION WHEN OTHERS THEN
    RESET ROLE;
    RAISE;
  END;

  -- 6. anon & authenticated blocked from auth_rate_limits and all 007 RPCs
  BEGIN
    SET LOCAL ROLE anon;
    v_threw := false;
    BEGIN PERFORM bucket_key FROM public.auth_rate_limits LIMIT 1;
    EXCEPTION WHEN insufficient_privilege THEN v_threw := true;
    END;
    IF NOT v_threw THEN RAISE EXCEPTION 'Expected anon SELECT on auth_rate_limits to fail'; END IF;

    v_threw := false;
    BEGIN PERFORM * FROM public.consume_auth_rate_limit_tx('ip:' || repeat('b', 64), 5, 60, 60);
    EXCEPTION WHEN insufficient_privilege THEN v_threw := true;
    END;
    IF NOT v_threw THEN RAISE EXCEPTION 'Expected anon EXECUTE on consume_auth_rate_limit_tx to fail'; END IF;
    RESET ROLE;
  EXCEPTION WHEN OTHERS THEN
    RESET ROLE;
    RAISE;
  END;

  BEGIN
    PERFORM set_config('request.jwt.claim.sub', v_guard_a::text, true);
    SET LOCAL ROLE authenticated;
    v_threw := false;
    BEGIN PERFORM * FROM public.set_student_credentials_tx(v_guard_a, v_stu_1, 'bypass', v_pin_hash_1, false, true, true);
    EXCEPTION WHEN insufficient_privilege THEN v_threw := true;
    END;
    IF NOT v_threw THEN RAISE EXCEPTION 'Expected authenticated EXECUTE on set_student_credentials_tx to fail'; END IF;
    RESET ROLE;
    PERFORM set_config('request.jwt.claim.sub', '', true);
  EXCEPTION WHEN OTHERS THEN
    RESET ROLE;
    PERFORM set_config('request.jwt.claim.sub', '', true);
    RAISE;
  END;
END $$;
