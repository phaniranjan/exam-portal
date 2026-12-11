-- Negative standalone transaction test: committing a question without any current
-- question_answer_keys revision MUST fail at COMMIT time.
BEGIN;
INSERT INTO public.questions (
  id, paper_id, section, question_number, question_text, options, correct_option, marks
) VALUES (
  'd0000000-0000-0000-0000-000000000097',
  'b0000000-0000-0000-0000-000000000001',
  'Mathematics',
  97,
  'Question without answer key must fail commit',
  '{"A": "1", "B": "2"}'::jsonb,
  'A',
  2
);
COMMIT;
