import fs from 'node:fs';
import path from 'node:path';
import { createJiti } from 'jiti';

const [migrationsDir, batchPath] = process.argv.slice(2);
if (!migrationsDir || !batchPath) {
  console.error('Usage: node scripts/build-staging-migration-batch.mjs <migrationsDir> <batchSqlPath>');
  process.exit(2);
}

const jiti = createJiti(import.meta.url);
const { validateAndPrepareTransactionalMigration } = jiti(
  path.resolve(process.cwd(), 'src/infrastructure/db/migrationSqlValidator.ts')
);

const files = fs
  .readdirSync(migrationsDir)
  .filter((name) => /^\d{3}_.*\.sql$/.test(name))
  .sort();

const lines = [
  '\\set ON_ERROR_STOP on',
  'DO $$',
  'BEGIN',
  '  IF NOT pg_try_advisory_lock(540054001) THEN',
  "    RAISE EXCEPTION 'Concurrent staging migration runner already holds advisory lock 540054001' USING ERRCODE = '55P03';",
  '  END IF;',
  'END $$;',
  '',
  'CREATE TABLE IF NOT EXISTS public.schema_migrations (',
  '  version TEXT PRIMARY KEY,',
  '  checksum_sha256 TEXT NOT NULL,',
  '  applied_at TIMESTAMPTZ NOT NULL DEFAULT now()',
  ');',
  'REVOKE ALL ON public.schema_migrations FROM PUBLIC, anon, authenticated;',
  'GRANT ALL ON public.schema_migrations TO service_role;',
  '',
];

for (const file of files) {
  const fullPath = path.join(migrationsDir, file);
  const raw = fs.readFileSync(fullPath, 'utf8');
  const prepared = validateAndPrepareTransactionalMigration(file, raw);
  const escapedVersion = prepared.version.replace(/'/g, "''");

  lines.push(
    `SELECT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version = '${escapedVersion}' AND checksum_sha256 <> '${prepared.checksumSha256}') AS mig_is_drift \\gset`,
    '\\if :mig_is_drift',
    `DO $$ BEGIN RAISE EXCEPTION 'Migration checksum drift detected for ${escapedVersion}' USING ERRCODE = '22023'; END $$;`,
    '\\endif',
    `SELECT NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version = '${escapedVersion}') AS mig_should_apply \\gset`,
    '\\if :mig_should_apply',
    'BEGIN;',
    prepared.transactionalBody,
    `INSERT INTO public.schema_migrations (version, checksum_sha256) VALUES ('${escapedVersion}', '${prepared.checksumSha256}');`,
    'COMMIT;',
    '\\endif',
    ''
  );
}

lines.push('SELECT pg_advisory_unlock(540054001);');
fs.writeFileSync(batchPath, lines.join('\n'), 'utf8');
