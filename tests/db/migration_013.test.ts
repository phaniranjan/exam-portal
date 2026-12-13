import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const repoRoot = process.cwd();
const migrationPath = path.join(repoRoot, 'supabase/migrations/013_pdf_ingestion_pipeline.sql');
const rollbackPath = path.join(
  repoRoot,
  'supabase/rollbacks/013_pdf_ingestion_pipeline_rollback.sql'
);

describe('Phase 3.0 migration 013 PDF ingestion pipeline & durable queue', () => {
  it('defines ingestion tables, checksum scoping, SKIP LOCKED worker RPCs, and four-eyes promotion without auto-publish', () => {
    expect(existsSync(migrationPath)).toBe(true);
    expect(existsSync(rollbackPath)).toBe(true);

    const sql = readFileSync(migrationPath, 'utf8');
    const rollbackSql = readFileSync(rollbackPath, 'utf8');

    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS public\.ingestion_batches/i);
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS public\.source_documents/i);
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS public\.ingestion_jobs/i);
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS public\.extracted_questions/i);
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS public\.content_review_history/i);

    expect(sql).toMatch(/idx_source_documents_sha256/i);
    expect(sql).toMatch(/uq_source_documents_checksum_paper_rev/i);
    expect(sql).toMatch(/uq_ingestion_jobs_active_doc/i);

    expect(sql).toMatch(/chk_extracted_questions_four_eyes/i);
    expect(sql).toMatch(/chk_extracted_questions_promotion_requires_approval/i);
    expect(sql).toMatch(/FOR UPDATE SKIP LOCKED/i);

    expect(sql).toMatch(/CREATE OR REPLACE FUNCTION public\.ingestion_create_batch_document_and_job_tx/i);
    expect(sql).toMatch(/CREATE OR REPLACE FUNCTION public\.ingestion_claim_next_job_tx/i);
    expect(sql).toMatch(/CREATE OR REPLACE FUNCTION public\.ingestion_reclaim_expired_leases_tx/i);
    expect(sql).toMatch(/CREATE OR REPLACE FUNCTION public\.ingestion_heartbeat_job_tx/i);
    expect(sql).toMatch(/CREATE OR REPLACE FUNCTION public\.ingestion_complete_job_tx/i);
    expect(sql).toMatch(/CREATE OR REPLACE FUNCTION public\.ingestion_fail_job_tx/i);
    expect(sql).toMatch(/CREATE OR REPLACE FUNCTION public\.ingestion_retry_or_cancel_job_tx/i);
    expect(sql).toMatch(/CREATE OR REPLACE FUNCTION public\.admin_review_extracted_question_tx/i);
    expect(sql).toMatch(/CREATE OR REPLACE FUNCTION public\.admin_promote_extracted_question_tx/i);

    expect(sql).toMatch(/ENABLE ROW LEVEL SECURITY/i);
    expect(sql).toMatch(/REVOKE ALL ON FUNCTION public\.ingestion_claim_next_job_tx/i);
    expect(rollbackSql).toMatch(/Refusing destructive rollback/i);
    expect(rollbackSql).toMatch(/DROP TABLE IF EXISTS public\.content_review_history/i);
  });
});
