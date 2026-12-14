#!/usr/bin/env bash
set -euo pipefail

# Controlled, fail-closed, concurrency-safe PostgreSQL migration runner for staging.
# - Validates target host & database against protected production patterns + approved-db-targets.json allowlist.
# - Holds PostgreSQL session advisory lock 540054001 across schema check + migration apply + checksum recording.
# - Executes each pending migration and its schema_migrations insert inside one atomic transaction.

DB_URL="${STAGING_MIGRATION_DB_URL:-${DATABASE_URL:-}}"
MIGRATIONS_DIR="supabase/migrations"
ALLOWLIST_FILE="infra/staging/approved-db-targets.json"
DRY_RUN=false
ALLOW_LOOPBACK_DRILL=false

while [ "$#" -gt 0 ]; do
  case "$1" in
    --db-url)
      DB_URL="$2"
      shift 2
      ;;
    --migrations-dir)
      MIGRATIONS_DIR="$2"
      shift 2
      ;;
    --allowlist-file)
      ALLOWLIST_FILE="$2"
      shift 2
      ;;
    --allow-loopback-drill)
      ALLOW_LOOPBACK_DRILL=true
      shift 1
      ;;
    --dry-run)
      DRY_RUN=true
      shift 1
      ;;
    *)
      echo "Unknown argument: $1" >&2
      exit 2
      ;;
  esac
done

if [ ! -d "$MIGRATIONS_DIR" ]; then
  echo "Migrations directory not found: $MIGRATIONS_DIR" >&2
  exit 1
fi

mapfile -t MIGRATION_FILES < <(find "$MIGRATIONS_DIR" -maxdepth 1 -type f -name '[0-9][0-9][0-9]_*.sql' | sort)
if [ "${#MIGRATION_FILES[@]}" -eq 0 ]; then
  echo "No numbered *.sql migrations found in $MIGRATIONS_DIR" >&2
  exit 1
fi

if [ "$DRY_RUN" = true ]; then
  for f in "${MIGRATION_FILES[@]}"; do
    sum="$(sha256sum "$f" | awk '{print $1}')"
    echo "DRY_RUN $(basename "$f") sha256=$sum"
  done
  exit 0
fi

if [ -z "$DB_URL" ]; then
  echo "Missing database URL (--db-url or STAGING_MIGRATION_DB_URL / DATABASE_URL)." >&2
  exit 1
fi

if [ ! -f "$ALLOWLIST_FILE" ]; then
  echo "Database target allowlist file not found: $ALLOWLIST_FILE" >&2
  exit 1
fi

# Fail-closed target validation: reject production patterns and require explicit allowlist for remote DBs.
node - "$DB_URL" "$ALLOWLIST_FILE" "$ALLOW_LOOPBACK_DRILL" <<'NODE'
const fs = require('node:fs');

const [dbUrl, allowlistPath, allowLoopbackRaw] = process.argv.slice(2);
const allowLoopback = allowLoopbackRaw === 'true';

let parsed;
try {
  parsed = new URL(dbUrl);
} catch {
  console.error('Invalid database URL syntax.');
  process.exit(1);
}

if (parsed.protocol !== 'postgres:' && parsed.protocol !== 'postgresql:') {
  console.error(`Unsupported DB protocol: ${parsed.protocol}`);
  process.exit(1);
}

const hostname = parsed.hostname.toLowerCase();
const database = decodeURIComponent(parsed.pathname.replace(/^\/+/, '')).trim();
if (!hostname || !database) {
  console.error('Database URL must specify both hostname and database name.');
  process.exit(1);
}

const policy = JSON.parse(fs.readFileSync(allowlistPath, 'utf8'));
const prodPatterns = (policy.protectedDatabasePatterns || []).map((p) => new RegExp(p, 'i'));
if (prodPatterns.some((re) => re.test(hostname) || re.test(database))) {
  console.error(`Refusing migration against protected production DB target: ${hostname}/${database}`);
  process.exit(1);
}

const isLoopback = hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '::1';
const approved = (policy.approvedStagingDbTargets || []).some(
  (t) =>
    String(t.host || '').toLowerCase() === hostname &&
    String(t.database || '') === database
);

if (!approved) {
  if (isLoopback && allowLoopback) {
    process.exit(0);
  }
  console.error(
    `Refusing migration against unapproved DB target '${hostname}/${database}'. Register non-production target in ${allowlistPath} or pass --allow-loopback-drill for local CI drills.`
  );
  process.exit(1);
}
NODE

WORK_DIR="$(mktemp -d)"
cleanup() {
  rm -rf "$WORK_DIR"
}
trap cleanup EXIT

BATCH_SQL="$WORK_DIR/apply_batch.sql"

node - "$MIGRATIONS_DIR" "$BATCH_SQL" <<'NODE'
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const [migrationsDir, batchPath] = process.argv.slice(2);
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
  const checksum = crypto.createHash('sha256').update(raw).digest('hex');

  const nonCommentSql = raw
    .split(/\r?\n/)
    .filter((line) => !/^\s*--/.test(line))
    .join('\n');
  if (/\b(?:CREATE\s+(?:UNIQUE\s+)?INDEX|DROP\s+INDEX|REINDEX(?:\s+\w+)*)\s+CONCURRENTLY\b/i.test(nonCommentSql)) {
    console.error(`Migration ${file} uses CONCURRENTLY DDL and cannot run inside an atomic transaction block.`);
    process.exit(1);
  }

  // Strip standalone outer transaction boundaries so DDL + schema_migrations recording share one atomic commit.
  const body = raw
    .split(/\r?\n/)
    .filter((line) => !/^\s*(BEGIN|COMMIT)\s*;\s*$/i.test(line))
    .join('\n');

  const escapedVersion = file.replace(/'/g, "''");
  lines.push(
    `SELECT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version = '${escapedVersion}' AND checksum_sha256 <> '${checksum}') AS mig_is_drift \\gset`,
    '\\if :mig_is_drift',
    `DO $$ BEGIN RAISE EXCEPTION 'Migration checksum drift detected for ${escapedVersion}' USING ERRCODE = '22023'; END $$;`,
    '\\endif',
    `SELECT NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version = '${escapedVersion}') AS mig_should_apply \\gset`,
    '\\if :mig_should_apply',
    'BEGIN;',
    body,
    `INSERT INTO public.schema_migrations (version, checksum_sha256) VALUES ('${escapedVersion}', '${checksum}');`,
    'COMMIT;',
    '\\endif',
    ''
  );
}

lines.push('SELECT pg_advisory_unlock(540054001);');
fs.writeFileSync(batchPath, lines.join('\n'), 'utf8');
NODE

psql "$DB_URL" -v ON_ERROR_STOP=1 -f "$BATCH_SQL" >/dev/null
TOTAL_COUNT="${#MIGRATION_FILES[@]}"
RECORDED_COUNT="$(psql "$DB_URL" -t -A -v ON_ERROR_STOP=1 -c "SELECT COUNT(*) FROM public.schema_migrations;")"
echo "Migration run complete: recorded=$RECORDED_COUNT files=$TOTAL_COUNT"
