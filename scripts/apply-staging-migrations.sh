#!/usr/bin/env bash
set -euo pipefail

# Controlled, checksum-verified database migration runner for staging/non-production PostgreSQL.
# Refuses production targets unless explicitly prevented by dedicated release gating.

DB_URL="${STAGING_MIGRATION_DB_URL:-${DATABASE_URL:-}}"
MIGRATIONS_DIR="supabase/migrations"
DRY_RUN=false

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

# Strip query/credentials before checking host/db name patterns so password text cannot false-match,
# while still checking host + database path strictly.
DB_HOST_AND_PATH="$(printf '%s' "$DB_URL" | sed -E 's#^postgres(ql)?://([^/@]+@)?##; s#\?.*$##')"
case "${DB_HOST_AND_PATH,,}" in
  *prod*|*production*)
    echo "Refusing staging migration against protected production host/database: $DB_HOST_AND_PATH" >&2
    exit 1
    ;;
esac

psql "$DB_URL" -v ON_ERROR_STOP=1 <<'SQL' >/dev/null
CREATE TABLE IF NOT EXISTS public.schema_migrations (
  version TEXT PRIMARY KEY,
  checksum_sha256 TEXT NOT NULL,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
REVOKE ALL ON public.schema_migrations FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.schema_migrations TO service_role;
SQL

applied_count=0
skipped_count=0

for f in "${MIGRATION_FILES[@]}"; do
  version="$(basename "$f")"
  checksum="$(sha256sum "$f" | awk '{print $1}')"
  existing_checksum="$(psql "$DB_URL" -t -A -v ON_ERROR_STOP=1 -v ver="$version" <<'SQL'
SELECT checksum_sha256 FROM public.schema_migrations WHERE version = :'ver';
SQL
)"

  if [ -n "$existing_checksum" ]; then
    if [ "$existing_checksum" != "$checksum" ]; then
      echo "Migration checksum drift detected for $version! expected=$existing_checksum actual=$checksum" >&2
      exit 1
    fi
    skipped_count=$((skipped_count + 1))
    continue
  fi

  echo "Applying migration $version..."
  psql "$DB_URL" -v ON_ERROR_STOP=1 -f "$f" >/dev/null
  psql "$DB_URL" -v ON_ERROR_STOP=1 -v ver="$version" -v csum="$checksum" <<'SQL' >/dev/null
INSERT INTO public.schema_migrations (version, checksum_sha256) VALUES (:'ver', :'csum');
SQL
  applied_count=$((applied_count + 1))
done

echo "Migration run complete: applied=$applied_count skipped=$skipped_count total=${#MIGRATION_FILES[@]}"
