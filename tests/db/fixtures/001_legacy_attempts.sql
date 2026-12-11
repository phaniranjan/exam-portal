-- Legacy 001 fixtures inserted BEFORE applying 002_security_and_evaluation_hardening.sql.
-- Covers recomputed match, aggregate-only divergence, unrecoverable data, expired active rows,
-- and unexpired active rows without active_session_token.

INSERT INTO public.user_attempts (
  id, user_id, paper_id, started_at, completed_at, score, max_score, responses, palette_status, is_submitted
)
VALUES
  -- 1. Submitted legacy attempt whose responses match recomputed score (12/12) -> legacy-001-recomputed-match
  (
    'e0000000-0000-0000-0000-000000000001',
    '11111111-1111-1111-1111-111111111111',
    'b0000000-0000-0000-0000-000000000001',
    now() - interval '2 hours',
    now() - interval '1 hour 40 minutes',
    12,
    12,
    '{
      "d0000000-0000-0000-0000-000000000001": "A",
      "d0000000-0000-0000-0000-000000000002": "B",
      "d0000000-0000-0000-0000-000000000003": "B",
      "d0000000-0000-0000-0000-000000000004": "B",
      "d0000000-0000-0000-0000-000000000005": "C"
    }'::jsonb,
    '{}'::jsonb,
    true
  ),
  -- 2. Submitted legacy attempt whose stored score diverges (99 / 13) -> legacy-001-aggregate-only
  (
    'e0000000-0000-0000-0000-000000000002',
    '22222222-2222-2222-2222-222222222222',
    'b0000000-0000-0000-0000-000000000001',
    now() - interval '3 hours',
    now() - interval '2 hours 50 minutes',
    99,
    13,
    '{"d0000000-0000-0000-0000-000000000001": "A"}'::jsonb,
    '{}'::jsonb,
    true
  ),
  -- 3. Submitted legacy attempt with malformed non-object responses and negative score -> legacy-001-unrecoverable
  (
    'e0000000-0000-0000-0000-000000000003',
    NULL,
    'b0000000-0000-0000-0000-000000000001',
    now() - interval '4 hours',
    now() - interval '5 hours',
    -2,
    12,
    '[]'::jsonb,
    '{}'::jsonb,
    true
  ),
  -- 4. Unsubmitted legacy attempt already past 25-min deadline -> auto-expired SUBMITTED / TIME_EXPIRED + is_submitted = true
  (
    'e0000000-0000-0000-0000-000000000004',
    '11111111-1111-1111-1111-111111111111',
    'b0000000-0000-0000-0000-000000000001',
    now() - interval '90 minutes',
    NULL,
    0,
    0,
    '{"d0000000-0000-0000-0000-000000000001": "A"}'::jsonb,
    '{}'::jsonb,
    false
  ),
  -- 5. Unsubmitted legacy attempt still within 25-min window -> IN_PROGRESS with active_session_token NULL
  (
    'e0000000-0000-0000-0000-000000000005',
    '22222222-2222-2222-2222-222222222222',
    'b0000000-0000-0000-0000-000000000001',
    now() - interval '5 minutes',
    NULL,
    0,
    0,
    '{"d0000000-0000-0000-0000-000000000002": "B"}'::jsonb,
    '{}'::jsonb,
    false
  );
