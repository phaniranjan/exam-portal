#!/usr/bin/env bash
set -euo pipefail

# Controlled, fail-closed, concurrency-safe PostgreSQL migration runner for staging.
# - Validates target host & database against protected production patterns + approved-db-targets.json allowlist.
# - Holds PostgreSQL session advisory lock 540054001 across schema check + migration apply + checksum recording.
# - Uses src/infrastructure/db/migrationSqlValidator.ts (via scripts/build-staging-migration-batch.mjs) to enforce
#   the transactional SQL subset and execute each migration + schema_migrations insert atomically.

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
node scripts/build-staging-migration-batch.mjs "$MIGRATIONS_DIR" "$BATCH_SQL"

psql "$DB_URL" -v ON_ERROR_STOP=1 -f "$BATCH_SQL" >/dev/null
TOTAL_COUNT="${#MIGRATION_FILES[@]}"
RECORDED_COUNT="$(psql "$DB_URL" -t -A -v ON_ERROR_STOP=1 -c "SELECT COUNT(*) FROM public.schema_migrations;")"
echo "Migration run complete: recorded=$RECORDED_COUNT files=$TOTAL_COUNT"
