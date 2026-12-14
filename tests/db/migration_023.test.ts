import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const migrationPath = path.join(
  process.cwd(),
  'supabase/migrations/023_content_coverage_and_readiness.sql'
);
const rollbackPath = path.join(
  process.cwd(),
  'supabase/rollbacks/023_content_coverage_and_readiness_rollback.sql'
);

describe('Migration 023 Phase 4.2 Content Coverage & Readiness contract', () => {
  it('defines expected_question_count, classification_verified provenance, STABLE SECURITY INVOKER reporting RPCs, and guarded rollback', () => {
    const sql = readFileSync(migrationPath, 'utf8');
    const rollback = readFileSync(rollbackPath, 'utf8');

    expect(sql).toMatch(/expected_question_count\s+INT\s+NULL/i);
    expect(sql).toMatch(/classification_verified_by\s+UUID\s+NULL/i);
    expect(sql).toMatch(/clear_stale_classification_verification/i);
    expect(sql).toMatch(/clear_stale_expected_question_count_verification/i);
    expect(sql).toMatch(/clear_stale_expected_count_on_job_reprocess/i);
    expect(sql).toMatch(/Authenticated active staff actor profile is required/i);
    expect(sql).toMatch(/CREATE OR REPLACE FUNCTION public\.admin_get_content_coverage_raw\(/i);
    expect(sql).toMatch(/CREATE OR REPLACE FUNCTION public\.admin_get_paper_readiness_detail_raw\(/i);
    expect(sql).toMatch(/STABLE\s+SECURITY INVOKER/i);
    expect(sql).toMatch(/REVOKE ALL ON FUNCTION public\.admin_get_content_coverage_raw[\s\S]*FROM PUBLIC, anon, authenticated/i);
    expect(sql).toMatch(/GRANT EXECUTE ON FUNCTION public\.admin_get_content_coverage_raw[\s\S]*TO service_role/i);
    expect(rollback).toMatch(/Refusing rollback 023/i);
    expect(rollback).toMatch(/trg_source_documents_clear_stale_expected_count/i);
    expect(rollback).toMatch(/trg_ingestion_jobs_clear_stale_expected_count/i);
  });
});
