import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const repoRoot = process.cwd();
const migrationPath = path.join(
  repoRoot,
  'supabase/migrations/022_ingestion_quality_audit_and_review_hardening.sql'
);
const rollbackPath = path.join(
  repoRoot,
  'supabase/rollbacks/022_ingestion_quality_audit_and_review_hardening_rollback.sql'
);

describe('Phase 4.1.2 migration 022 ingestion quality audit & review hardening', () => {
  it('defines safeguards 1-5, least-privilege SECURITY INVOKER reporting RPCs, and Migration 013 rollback compatibility', () => {
    expect(existsSync(migrationPath)).toBe(true);
    expect(existsSync(rollbackPath)).toBe(true);

    const sql = readFileSync(migrationPath, 'utf8');
    const rollbackSql = readFileSync(rollbackPath, 'utf8');

    expect(sql).toMatch(/submitted_by/i);
    expect(sql).toMatch(/answer_key_verified_by/i);
    expect(sql).toMatch(/validation_reconciled_at/i);
    expect(sql).toMatch(/p_expected_updated_at\s+TIMESTAMPTZ\s+DEFAULT\s+NULL/i);
    expect(sql).toMatch(/ERRCODE = '40001'/i);
    expect(sql).toMatch(/CREATE OR REPLACE FUNCTION public\.admin_get_ingestion_quality_report/i);
    expect(sql).toMatch(/CREATE OR REPLACE FUNCTION public\.admin_list_ingestion_audit_events/i);
    expect(sql).not.toMatch(/\bSECURITY DEFINER\b/i);
    expect(sql).toMatch(/REVOKE ALL ON FUNCTION public\.admin_get_ingestion_quality_report[\s\S]*FROM PUBLIC, anon, authenticated/i);
    expect(sql).toMatch(/REVOKE ALL ON FUNCTION public\.admin_list_ingestion_audit_events[\s\S]*FROM PUBLIC, anon, authenticated/i);
    expect(sql).toMatch(/v_limit\s+INT\s*:=\s*LEAST\(GREATEST\(COALESCE\(p_limit,\s*50\),\s*1\),\s*101\)/i);

    expect(rollbackSql).toMatch(/Refusing destructive rollback/i);
    expect(rollbackSql).toMatch(/CREATE OR REPLACE FUNCTION public\.admin_review_extracted_question_tx\(\s*p_actor_user_id UUID,\s*p_actor_role TEXT,\s*p_draft_id UUID,\s*p_action TEXT,\s*p_edits JSONB DEFAULT NULL,\s*p_review_notes TEXT DEFAULT NULL\s*\)/i);
    expect(rollbackSql).toMatch(/GRANT EXECUTE ON FUNCTION public\.admin_review_extracted_question_tx\(UUID, TEXT, UUID, TEXT, JSONB, TEXT\) TO service_role/i);
  });
});
