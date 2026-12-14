import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { validateAndPrepareTransactionalMigration } from '@/src/infrastructure/db/migrationSqlValidator';

describe('Phase 5.4 transactional migration SQL subset validator (TDD)', () => {
  it('validates all existing numbered supabase/migrations/*.sql files cleanly', () => {
    const migrationsDir = path.join(process.cwd(), 'supabase/migrations');
    const files = readdirSync(migrationsDir)
      .filter((name) => /^\d{3}_.*\.sql$/.test(name))
      .sort();
    expect(files.length).toBeGreaterThanOrEqual(24);

    for (const file of files) {
      const sql = readFileSync(path.join(migrationsDir, file), 'utf8');
      const prepared = validateAndPrepareTransactionalMigration(file, sql);
      expect(prepared.version).toBe(file);
      expect(prepared.transactionalBody.length).toBeGreaterThan(0);
    }
  });

  it('rejects multiline, block-commented, and inline-commented CONCURRENTLY or non-transactional DDL', () => {
    expect(() =>
      validateAndPrepareTransactionalMigration(
        '090_multiline.sql',
        `BEGIN;\nCREATE INDEX\n  -- sneaky comment\n  CONCURRENTLY idx_foo ON public.exams (slug);\nCOMMIT;`
      )
    ).toThrow(/non-transactional.*CONCURRENTLY/i);

    expect(() =>
      validateAndPrepareTransactionalMigration(
        '091_block_comment.sql',
        `/* outer /* nested */ comment */ REINDEX /* split */ INDEX CONCURRENTLY idx_foo;`
      )
    ).toThrow(/non-transactional.*CONCURRENTLY/i);

    expect(() =>
      validateAndPrepareTransactionalMigration(
        '092_add_value.sql',
        `ALTER TYPE public.my_enum ADD VALUE 'new_val';`
      )
    ).toThrow(/non-transactional.*ALTER TYPE/i);

    expect(() =>
      validateAndPrepareTransactionalMigration('093_vacuum.sql', `VACUUM ANALYZE public.exams;`)
    ).toThrow(/non-transactional.*VACUUM/i);
  });

  it('rejects mid-file top-level COMMIT/BEGIN/ROLLBACK statements while preserving dollar-quoted bodies', () => {
    expect(() =>
      validateAndPrepareTransactionalMigration(
        '094_split_tx.sql',
        `BEGIN;\nCREATE TABLE public.a (id INT);\nCOMMIT; -- split tx\nBEGIN;\nCREATE TABLE public.b (id INT);\nCOMMIT;`
      )
    ).toThrow(/multiple|mid-file/i);

    expect(() =>
      validateAndPrepareTransactionalMigration(
        '095_rollback.sql',
        `CREATE TABLE public.a (id INT); ROLLBACK;`
      )
    ).toThrow(/non-transactional|ROLLBACK|SAVEPOINT/i);

    const safeFn = `
      BEGIN;
      CREATE OR REPLACE FUNCTION public.test_fn() RETURNS VOID LANGUAGE plpgsql AS $$
      BEGIN
        -- Notice string literals and PL/pgSQL BEGIN/COMMIT comments stay intact
        RAISE NOTICE 'updated concurrently; BEGIN; COMMIT;';
      END;
      $$;
      COMMIT; -- end outer tx
    `;
    const prepared = validateAndPrepareTransactionalMigration('096_safe_dollar.sql', safeFn);
    expect(prepared.transactionalBody).toContain('CREATE OR REPLACE FUNCTION public.test_fn()');
    expect(prepared.transactionalBody).toContain('updated concurrently; BEGIN; COMMIT;');
    expect(prepared.transactionalBody).not.toMatch(/^\s*BEGIN\s*;/im);
    expect(prepared.transactionalBody).not.toMatch(/^\s*COMMIT\s*;/im);
  });
});
