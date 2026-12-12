import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const repoRoot = process.cwd();
const migrationPath = path.join(
  repoRoot,
  'supabase/migrations/010_admin_question_lifecycle_foundation.sql'
);
const rollbackPath = path.join(
  repoRoot,
  'supabase/rollbacks/010_admin_question_lifecycle_foundation_rollback.sql'
);

describe('Phase 2.7 migration 010 admin taxonomy, question_versions lifecycle, and audit logs', () => {
  it('defines subjects, exam_sections, versioned question lifecycle with four-eyes & AI guards, and append-only audit logs', () => {
    expect(existsSync(migrationPath)).toBe(true);
    expect(existsSync(rollbackPath)).toBe(true);

    const sql = readFileSync(migrationPath, 'utf8');
    const rollbackSql = readFileSync(rollbackPath, 'utf8');

    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS public\.subjects/i);
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS public\.exam_sections/i);
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS public\.question_versions/i);
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS public\.admin_audit_logs/i);
    expect(sql).toMatch(/CONSTRAINT uq_question_versions_id_question UNIQUE \(id, question_id\)/i);
    expect(sql).toMatch(
      /lifecycle_status IN \('draft', 'in_review', 'approved', 'published', 'rejected', 'retired'\)/i
    );
    expect(sql).toMatch(/prepared_by IS DISTINCT FROM approved_by/i);
    expect(sql).toMatch(/origin_source <> 'AI_EXTRACTED'\s+OR lifecycle_status <> 'published'/i);
    expect(sql).toMatch(/jsonb_contains_sensitive_metadata_key/i);
    expect(sql).toMatch(
      /REVOKE ALL ON public\.subjects,\s*public\.exam_sections,\s*public\.question_versions,\s*public\.admin_audit_logs\s+FROM PUBLIC, anon, authenticated/i
    );
    expect(sql).toMatch(/lifecycle_status = 'published'/i);
    expect(sql).toMatch(/SET search_path = public, pg_temp/i);
    expect(sql).toMatch(/CONSTRAINT uq_subjects_id_exam_class UNIQUE \(id, exam_id, target_class\)/i);
    expect(sql).toMatch(/CONSTRAINT fk_exam_sections_subject_exam_class\s+FOREIGN KEY \(subject_id, exam_id, target_class\)/i);
    expect(sql).toMatch(/CONSTRAINT uq_exam_sections_id_exam_class UNIQUE \(id, exam_id, target_class\)/i);
    expect(sql).toMatch(/CONSTRAINT fk_question_versions_subject_exam_class\s+FOREIGN KEY \(subject_id, exam_id, target_class\)/i);
    expect(sql).toMatch(/CONSTRAINT fk_question_versions_section_exam_class\s+FOREIGN KEY \(section_id, exam_id, target_class\)/i);
    expect(sql).toMatch(/CREATE OR REPLACE FUNCTION public\.admin_transition_question_version_lifecycle_tx/i);
    expect(sql).toMatch(/FOR UPDATE/i);
    expect(sql).toMatch(/lifecycle_status IS DISTINCT FROM p_expected_status/i);
    expect(sql).toMatch(/CREATE OR REPLACE FUNCTION public\.admin_create_exam_with_audit/i);
    expect(sql).toMatch(/CREATE OR REPLACE FUNCTION public\.admin_create_subject_with_audit/i);
    expect(sql).toMatch(/CREATE OR REPLACE FUNCTION public\.admin_create_exam_section_with_audit/i);
    expect(rollbackSql).toMatch(/Refusing destructive rollback/i);
    expect(rollbackSql).toMatch(/DROP FUNCTION IF EXISTS public\.admin_transition_question_version_lifecycle_tx/i);
    expect(rollbackSql).toMatch(/DROP TABLE IF EXISTS public\.admin_audit_logs/i);
    expect(rollbackSql).toMatch(/DROP TABLE IF EXISTS public\.question_versions/i);
  });
});
