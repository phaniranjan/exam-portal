#!/usr/bin/env bash
set -euo pipefail

PGHOST="${PGHOST:-${PG_HOST:-127.0.0.1}}"
PGUSER="${PGUSER:-postgres}"
PGDATABASE="${PGDATABASE:-exam_portal_test}"
export PGPASSWORD="${PGPASSWORD:-postgres}"

psql_cmd() {
  psql -h "$PGHOST" -U "$PGUSER" -d "$PGDATABASE" -v ON_ERROR_STOP=1 -v VERBOSITY=verbose "$@"
}

TMP_DIR="$(mktemp -d)"
cleanup() {
  rm -rf "$TMP_DIR"
}
trap cleanup EXIT

echo "=== Phase 5.1 Generated Load Seed Collision Guard, Concurrency & Teardown PG16 Tests ($PGDATABASE) ==="

# 1. Compile actual load-tests/lib/fixtures.ts and emit SQL/manifests directly via Node.js
cat > "$TMP_DIR/tsconfig.json" <<EOF
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "commonjs",
    "moduleResolution": "node",
    "esModuleInterop": true,
    "skipLibCheck": true,
    "strict": true,
    "rootDir": "$PWD",
    "baseUrl": "$PWD",
    "typeRoots": ["$PWD/node_modules/@types"],
    "types": ["node"],
    "paths": {
      "@/*": ["$PWD/*"]
    },
    "outDir": "$TMP_DIR/out"
  },
  "files": ["$PWD/load-tests/lib/fixtures.ts"]
}
EOF

./node_modules/.bin/tsc -p "$TMP_DIR/tsconfig.json"

FIXTURES_JS="$TMP_DIR/out/load-tests/lib/fixtures.js"
node - "$FIXTURES_JS" "$TMP_DIR" <<'NODE'
const fs = require('node:fs');
const path = require('node:path');
const [fixturesPath, outDir] = process.argv.slice(2);
const fixtures = require(fixturesPath);

for (const cfg of [
  { key: 'guard', runPrefix: 'pg16guard', count: 3, includeQuestionBank: false },
  { key: 'other', runPrefix: 'pg16other', count: 2, includeQuestionBank: false },
  { key: 'conc', runPrefix: 'pg16conc', count: 2, includeQuestionBank: false },
  { key: 'bank', runPrefix: 'pg16bank', count: 2, includeQuestionBank: true },
]) {
  const cohort = fixtures.buildSyntheticStudentCohort({
    count: cfg.count,
    runPrefix: cfg.runPrefix,
    targetClass: 6,
  });
  const paperFixture = fixtures.buildSyntheticPaperFixture({
    examSlug: 'aissee',
    targetClass: 6,
    questionCount: 5,
    runPrefix: cfg.runPrefix,
  });
  const { seedSql, manifest } = fixtures.buildSyntheticSeedSql({
    runId: cfg.runPrefix,
    cohort,
    paperFixture,
    includeQuestionBank: cfg.includeQuestionBank,
  });
  const cleanupSql = fixtures.buildSyntheticCleanupSql(manifest);
  const verifySql = fixtures.buildSyntheticCleanupVerificationSql(manifest);

  fs.writeFileSync(path.join(outDir, `seed_${cfg.key}.sql`), seedSql, 'utf8');
  fs.writeFileSync(path.join(outDir, `cleanup_${cfg.key}.sql`), cleanupSql, 'utf8');
  fs.writeFileSync(path.join(outDir, `verify_${cfg.key}.sql`), verifySql, 'utf8');
  fs.writeFileSync(path.join(outDir, `manifest_${cfg.key}.json`), JSON.stringify(manifest), 'utf8');
}
NODE

read_manifest_field() {
  local file="$1"
  local expr="$2"
  node -e "const m=JSON.parse(require('node:fs').readFileSync(process.argv[1],'utf8')); console.log($expr);" "$file"
}

GUARD_EXAM_ID="$(read_manifest_field "$TMP_DIR/manifest_guard.json" "m.examId")"
GUARD_PAPER_ID="$(read_manifest_field "$TMP_DIR/manifest_guard.json" "m.paperId")"
GUARD_FIRST_STU="$(read_manifest_field "$TMP_DIR/manifest_guard.json" "m.studentIds[0]")"
OTHER_EXAM_ID="$(read_manifest_field "$TMP_DIR/manifest_other.json" "m.examId")"
CONC_EXAM_ID="$(read_manifest_field "$TMP_DIR/manifest_conc.json" "m.examId")"

# 2. Clean insert from buildSyntheticSeedSql() succeeds
psql_cmd -f "$TMP_DIR/seed_guard.sql" >/dev/null

guard_exam_cnt="$(psql_cmd -tAc "SELECT COUNT(*) FROM public.exams WHERE id = '$GUARD_EXAM_ID'::uuid;")"
guard_paper_cnt="$(psql_cmd -tAc "SELECT COUNT(*) FROM public.test_papers WHERE id = '$GUARD_PAPER_ID'::uuid AND paper_origin = 'CURATED_CUSTOM' AND is_published = true AND is_student_visible = true;")"
guard_cred_cnt="$(psql_cmd -tAc "SELECT COUNT(*) FROM public.student_credentials WHERE username LIKE 'load_s_pg16guard_%';")"
if [ "$guard_exam_cnt" != "1" ] || [ "$guard_paper_cnt" != "1" ] || [ "$guard_cred_cnt" != "3" ]; then
  echo "Expected clean seed counts (1, 1, 3), got ($guard_exam_cnt, $guard_paper_cnt, $guard_cred_cnt)"
  exit 1
fi

# 3. Re-running exact generated seed SQL against pre-existing rows MUST fail closed with P0409
set +e
dup_output="$(psql_cmd -f "$TMP_DIR/seed_guard.sql" 2>&1)"
dup_exit=$?
set -e
if [ "$dup_exit" -eq 0 ]; then
  echo "Expected duplicate seed execution to fail closed with P0409, but it succeeded"
  exit 1
fi
echo "$dup_output" | grep -q "P0409" || { echo "$dup_output"; exit 1; }
echo "$dup_output" | grep -q "Refusing load seed:" || { echo "$dup_output"; exit 1; }

# 4. Disjoint runId coexists cleanly
psql_cmd -f "$TMP_DIR/seed_other.sql" >/dev/null
other_exam_cnt="$(psql_cmd -tAc "SELECT COUNT(*) FROM public.exams WHERE id = '$OTHER_EXAM_ID'::uuid;")"
if [ "$other_exam_cnt" != "1" ]; then
  echo "Expected disjoint run exam count 1, got $other_exam_cnt"
  exit 1
fi

# 5. Manifest-scoped teardown removes only pg16guard rows and leaves pg16other + baseline untouched
psql_cmd -f "$TMP_DIR/cleanup_guard.sql" >/dev/null

guard_exam_after="$(psql_cmd -tAc "SELECT COUNT(*) FROM public.exams WHERE id = '$GUARD_EXAM_ID'::uuid;")"
guard_paper_after="$(psql_cmd -tAc "SELECT COUNT(*) FROM public.test_papers WHERE id = '$GUARD_PAPER_ID'::uuid;")"
guard_prof_after="$(psql_cmd -tAc "SELECT COUNT(*) FROM public.profiles WHERE id = '$GUARD_FIRST_STU'::uuid;")"
guard_cred_after="$(psql_cmd -tAc "SELECT COUNT(*) FROM public.student_credentials WHERE username LIKE 'load_s_pg16guard_%';")"
other_exam_after="$(psql_cmd -tAc "SELECT COUNT(*) FROM public.exams WHERE id = '$OTHER_EXAM_ID'::uuid;")"
baseline_exam_after="$(psql_cmd -tAc "SELECT COUNT(*) FROM public.exams WHERE id = 'a0000000-0000-0000-0000-000000000001'::uuid;")"

if [ "$guard_exam_after" != "0" ] || [ "$guard_paper_after" != "0" ] || [ "$guard_prof_after" != "0" ] || [ "$guard_cred_after" != "0" ]; then
  echo "Expected zero pg16guard rows after cleanup, got ($guard_exam_after, $guard_paper_after, $guard_prof_after, $guard_cred_after)"
  exit 1
fi
if [ "$other_exam_after" != "1" ] || [ "$baseline_exam_after" != "1" ]; then
  echo "Expected pg16other ($other_exam_after) and baseline ($baseline_exam_after) exams preserved"
  exit 1
fi

# 6. Concurrent seed executions for the same runId serialize on pg_advisory_xact_lock and loser fails closed with P0409
CONC_READY_FILE="$TMP_DIR/conc_ready"
CONC_BODY_SQL="$TMP_DIR/seed_conc_inner.sql"
grep -v -E '^(BEGIN|COMMIT);$' "$TMP_DIR/seed_conc.sql" > "$CONC_BODY_SQL"

(
  {
    echo "BEGIN;"
    echo "SET LOCAL lock_timeout = '5s';"
    echo "SELECT pg_advisory_xact_lock(hashtext('ep-load-run-seed'), hashtext('pg16conc'));"
    echo "\\! touch '$CONC_READY_FILE'"
    echo "SELECT pg_sleep(1.0);"
    cat "$CONC_BODY_SQL"
    echo "COMMIT;"
  } | psql_cmd > "$TMP_DIR/conc_s1.log" 2>&1
) &
PID_S1=$!

for _ in $(seq 1 50); do
  if [ -f "$CONC_READY_FILE" ]; then
    break
  fi
  sleep 0.1
done
if [ ! -f "$CONC_READY_FILE" ]; then
  echo "Timed out waiting for concurrent seed Session 1 to acquire pg_advisory_xact_lock"
  wait "$PID_S1" || true
  cat "$TMP_DIR/conc_s1.log"
  exit 1
fi

set +e
psql_cmd -f "$TMP_DIR/seed_conc.sql" > "$TMP_DIR/conc_s2.log" 2>&1
S2_EXIT=$?
set -e

wait "$PID_S1"
S1_EXIT=$?

if [ "$S1_EXIT" -ne 0 ]; then
  echo "Expected concurrent seed Session 1 to succeed cleanly, log:"
  cat "$TMP_DIR/conc_s1.log"
  exit 1
fi
if [ "$S2_EXIT" -eq 0 ]; then
  echo "Expected concurrent seed Session 2 to fail closed after lock release, log:"
  cat "$TMP_DIR/conc_s2.log"
  exit 1
fi
if grep -q "23505" "$TMP_DIR/conc_s2.log"; then
  echo "Expected serialized preflight P0409 before unique constraint error 23505, log:"
  cat "$TMP_DIR/conc_s2.log"
  exit 1
fi
grep -q "P0409" "$TMP_DIR/conc_s2.log" || { cat "$TMP_DIR/conc_s2.log"; exit 1; }
grep -q "Refusing load seed:" "$TMP_DIR/conc_s2.log" || { cat "$TMP_DIR/conc_s2.log"; exit 1; }

conc_exam_cnt="$(psql_cmd -tAc "SELECT COUNT(*) FROM public.exams WHERE id = '$CONC_EXAM_ID'::uuid;")"
if [ "$conc_exam_cnt" != "1" ]; then
  echo "Expected serialized winner exam count 1, got $conc_exam_cnt"
  exit 1
fi

# 7. Clean up pg16conc and pg16other via generated buildSyntheticCleanupSql() scripts
psql_cmd -f "$TMP_DIR/cleanup_conc.sql" >/dev/null
psql_cmd -f "$TMP_DIR/cleanup_other.sql" >/dev/null

remaining_after_all="$(psql_cmd -tAc "SELECT COUNT(*) FROM public.exams WHERE id IN ('$CONC_EXAM_ID'::uuid, '$OTHER_EXAM_ID'::uuid);")"
if [ "$remaining_after_all" != "0" ]; then
  echo "Expected clean teardown of remaining synthetic test rows, got $remaining_after_all"
  exit 1
fi

# 8. Post-cleanup 20-table verification query must confirm zero residual mutable/immutable rows for guard/conc/other
for key in guard conc other; do
  verify_row="$(psql_cmd -tAc "SELECT row_to_json(v) FROM ($(cat "$TMP_DIR/verify_${key}.sql" | grep -v '^--' | tr -d ';')) v;")"
  node -e "const r=JSON.parse(process.argv[1]); const keys=Object.keys(r); if(keys.length!==20){ console.error('Expected 20 audited residual columns, got', keys.length); process.exit(1); } const sum=Object.values(r).reduce((a,b)=>a+Number(b),0); if(sum!==0){ console.error('Cleanup verification residual for', process.argv[2], r); process.exit(1); }" "$verify_row" "$key"
done

# 9. Verify full exam-bank seed (subjects, exam_sections, passages, questions, question_versions, question_answer_keys, test_paper_questions) inside an isolated rollback transaction
BANK_EXAM_ID="$(read_manifest_field "$TMP_DIR/manifest_bank.json" "m.examId")"
{
  echo "BEGIN;"
  grep -v -E '^(BEGIN|COMMIT);$' "$TMP_DIR/seed_bank.sql"
  echo "SET CONSTRAINTS ALL IMMEDIATE;"
  echo "DO \$\$ DECLARE qv_cnt INT; ak_cnt INT; tpq_cnt INT; BEGIN SELECT COUNT(*) INTO qv_cnt FROM public.question_versions WHERE exam_id = '$BANK_EXAM_ID'::uuid; SELECT COUNT(*) INTO ak_cnt FROM public.question_answer_keys k JOIN public.question_versions qv ON qv.id = k.question_version_id WHERE qv.exam_id = '$BANK_EXAM_ID'::uuid AND k.is_current = true; SELECT COUNT(*) INTO tpq_cnt FROM public.test_paper_questions tpq JOIN public.test_papers tp ON tp.id = tpq.paper_id WHERE tp.exam_id = '$BANK_EXAM_ID'::uuid; IF qv_cnt <> 5 OR ak_cnt <> 5 OR tpq_cnt <> 5 THEN RAISE EXCEPTION 'Expected full question bank seed counts (5,5,5), got (%,%,%)', qv_cnt, ak_cnt, tpq_cnt; END IF; END \$\$;"
  echo "ROLLBACK;"
} | psql_cmd >/dev/null

# 10. Execute PostgreSQL 16 telemetry probes end-to-end
psql_cmd -f load-tests/sql/pg_telemetry_probes.sql >/dev/null

# 11. Verify database-backed lifecycle ownership advisory lock serializes concurrent runs across operators/refs
LOCK_READY_FILE="$TMP_DIR/db_owner_lock_ready"
{
  echo "SELECT CASE WHEN pg_try_advisory_lock(hashtext('ep-load-test-db-owner'), 1) THEN 't' ELSE 'f' END;"
  echo "\\! touch '$LOCK_READY_FILE'"
  echo "SELECT pg_sleep(1.2);"
  echo "SELECT pg_advisory_unlock(hashtext('ep-load-test-db-owner'), 1);"
} | psql -h "$PGHOST" -U "$PGUSER" -d "$PGDATABASE" -X -t -A -v ON_ERROR_STOP=1 > "$TMP_DIR/db_owner_s1.out" 2>&1 &
PID_DB_LOCK=$!

for _ in $(seq 1 50); do
  if [ -f "$LOCK_READY_FILE" ]; then
    break
  fi
  sleep 0.1
done
if [ ! -f "$LOCK_READY_FILE" ]; then
  echo "Timed out waiting for DB owner advisory lock Session 1"
  wait "$PID_DB_LOCK" || true
  exit 1
fi

second_acquire="$(psql -h "$PGHOST" -U "$PGUSER" -d "$PGDATABASE" -X -t -A -v ON_ERROR_STOP=1 -c "SELECT CASE WHEN pg_try_advisory_lock(hashtext('ep-load-test-db-owner'), 1) THEN 't' ELSE 'f' END;")"
if [ "$second_acquire" != "f" ]; then
  echo "Expected concurrent second run to be rejected by active DB ownership lock (got '$second_acquire')"
  wait "$PID_DB_LOCK" || true
  exit 1
fi

wait "$PID_DB_LOCK"
reacquired="$(psql -h "$PGHOST" -U "$PGUSER" -d "$PGDATABASE" -X -t -A -v ON_ERROR_STOP=1 -c "SELECT pg_try_advisory_lock(hashtext('ep-load-test-db-owner'), 1), pg_advisory_unlock(hashtext('ep-load-test-db-owner'), 1);")"
if ! echo "$reacquired" | grep -q "^t|t$"; then
  echo "Expected DB ownership lock to be acquirable again after Session 1 release (got '$reacquired')"
  exit 1
fi

echo "PASS: Generated load seed collision guard, DB-backed lifecycle lock, full bank constraints, PG telemetry probes, and manifest teardown verified on $PGDATABASE"
