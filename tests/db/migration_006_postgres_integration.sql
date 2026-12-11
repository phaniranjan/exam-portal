-- PostgreSQL 16 integration tests for 006_guardian_onboarding_rpcs.sql
-- Tests guardian profile + role assignment, 1 -> N multi-child provisioning with provisional
-- consent only, statutory escalation rejection, cross-guardian isolation, session revocation
-- on withdrawal, and anon/authenticated RPC execution denial.

DO $$
DECLARE
  v_guard_a UUID := 'b6000000-0000-0000-0000-000000000001';
  v_guard_b UUID := 'b6000000-0000-0000-0000-000000000002';
  v_non_guard UUID := 'b6000000-0000-0000-0000-000000000003';
  v_child_1 UUID;
  v_child_2 UUID;
  v_threw BOOLEAN;
  v_revoked_reason TEXT;
  v_child_count INT;
BEGIN
  -- Seed an existing student profile to verify non-guardian escalation is blocked
  INSERT INTO public.profiles (id, account_type, auth_provider, display_name, account_status)
  VALUES (v_non_guard, 'student', 'local_pin', 'Existing Student', 'active');

  BEGIN
    SET LOCAL ROLE service_role;

    -- 1. Guardian profile + role creation & idempotency
    PERFORM * FROM public.ensure_guardian_profile_tx(v_guard_a, 'sub-guard-a', 'Guardian Alpha', false);
    PERFORM * FROM public.ensure_guardian_profile_tx(v_guard_b, 'sub-guard-b', 'Guardian Beta', false);

    -- Reject non-guardian escalation
    v_threw := false;
    BEGIN
      PERFORM * FROM public.ensure_guardian_profile_tx(v_non_guard, 'sub-stu-esc', 'Trying Guardian', false);
    EXCEPTION WHEN SQLSTATE 'P0403' THEN
      v_threw := true;
    END;
    IF NOT v_threw THEN RAISE EXCEPTION 'Expected non-guardian profile to fail guardian onboarding'; END IF;

    -- 2. Provision multiple children under Guardian Alpha with provisional consent only
    SELECT student_id INTO v_child_1
    FROM public.provision_guardian_student_tx(
      v_guard_a, 'Child Alpha 1', 6, 2015, 'parent', 'v1.0',
      'email_possession_attestation', 'provisional_non_statutory',
      '{"channel":"guardian_portal"}'::jsonb
    );

    SELECT student_id INTO v_child_2
    FROM public.provision_guardian_student_tx(
      v_guard_a, 'Child Alpha 2', 9, 2012, 'legal_guardian', 'v1.0',
      'statutory_dpdp_pending', 'provisional_non_statutory',
      '{"channel":"guardian_portal"}'::jsonb
    );

    SELECT COUNT(*) INTO v_child_count
    FROM public.guardian_student_links
    WHERE guardian_user_id = v_guard_a AND status = 'active';
    IF v_child_count <> 2 THEN
      RAISE EXCEPTION 'Expected Guardian Alpha to have 2 active linked children, got %', v_child_count;
    END IF;

    -- Reject claiming statutory_dpdp_verified in Phase 2.2 provisioning
    v_threw := false;
    BEGIN
      PERFORM * FROM public.provision_guardian_student_tx(
        v_guard_a, 'Child Statutory', 6, 2015, 'parent', 'v1.0',
        'statutory_dpdp_verified', 'statutory_dpdp_verified', '{}'::jsonb
      );
    EXCEPTION WHEN SQLSTATE 'P0403' THEN
      v_threw := true;
    END;
    IF NOT v_threw THEN RAISE EXCEPTION 'Expected statutory_dpdp_verified provisioning to fail with P0403'; END IF;

    -- 3. Cross-guardian isolation: Guardian Beta cannot capture consent or withdraw for Guardian Alpha's child
    v_threw := false;
    BEGIN
      PERFORM * FROM public.capture_provisional_consent_tx(
        v_guard_b, v_child_1, 'v1.1', 'email_possession_attestation', 'provisional_non_statutory', '{}'::jsonb
      );
    EXCEPTION WHEN SQLSTATE 'P0403' THEN
      v_threw := true;
    END;
    IF NOT v_threw THEN RAISE EXCEPTION 'Expected cross-guardian consent capture to fail with P0403'; END IF;

    v_threw := false;
    BEGIN
      PERFORM * FROM public.withdraw_child_consent_tx(v_guard_b, v_child_1, 'Malicious revoke');
    EXCEPTION WHEN SQLSTATE 'P0403' THEN
      v_threw := true;
    END;
    IF NOT v_threw THEN RAISE EXCEPTION 'Expected cross-guardian consent withdrawal to fail with P0403'; END IF;

    -- 4. Consent withdrawal atomically revokes active student sessions
    INSERT INTO public.auth_sessions (user_id, session_kind, token_hash, expires_at)
    VALUES (v_child_1, 'student_web', repeat('z', 64), now() + interval '1 hour');

    PERFORM * FROM public.withdraw_child_consent_tx(v_guard_a, v_child_1, 'Parent requested pause');

    SELECT revoked_reason INTO v_revoked_reason
    FROM public.auth_sessions
    WHERE user_id = v_child_1 AND token_hash = repeat('z', 64);
    IF v_revoked_reason IS DISTINCT FROM 'CONSENT_WITHDRAWN' THEN
      RAISE EXCEPTION 'Expected withdrawal to revoke active student session, got %', v_revoked_reason;
    END IF;

    RESET ROLE;
  EXCEPTION WHEN OTHERS THEN
    RESET ROLE;
    RAISE;
  END;

  -- 5. anon and authenticated must NOT be able to call RPCs directly
  BEGIN
    SET LOCAL ROLE anon;
    v_threw := false;
    BEGIN
      PERFORM * FROM public.ensure_guardian_profile_tx(v_guard_a, 'sub-anon', 'Anon', false);
    EXCEPTION WHEN insufficient_privilege THEN
      v_threw := true;
    END;
    IF NOT v_threw THEN RAISE EXCEPTION 'Expected anon EXECUTE on ensure_guardian_profile_tx to fail'; END IF;
    RESET ROLE;
  EXCEPTION WHEN OTHERS THEN
    RESET ROLE;
    RAISE;
  END;

  BEGIN
    PERFORM set_config('request.jwt.claim.sub', v_guard_a::text, true);
    SET LOCAL ROLE authenticated;
    v_threw := false;
    BEGIN
      PERFORM * FROM public.provision_guardian_student_tx(
        v_guard_a, 'Bypass', 6, 2015, 'parent', 'v1.0',
        'email_possession_attestation', 'provisional_non_statutory', '{}'::jsonb
      );
    EXCEPTION WHEN insufficient_privilege THEN
      v_threw := true;
    END;
    IF NOT v_threw THEN RAISE EXCEPTION 'Expected authenticated EXECUTE on provision_guardian_student_tx to fail'; END IF;
    RESET ROLE;
    PERFORM set_config('request.jwt.claim.sub', '', true);
  EXCEPTION WHEN OTHERS THEN
    RESET ROLE;
    PERFORM set_config('request.jwt.claim.sub', '', true);
    RAISE;
  END;
END $$;
