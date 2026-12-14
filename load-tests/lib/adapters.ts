import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import approvedTargetsConfig from '../config/approved-targets.json';
import type { SyntheticCleanupVerificationCounts } from './fixtures';
import type { PgTelemetrySummary } from './telemetry';

const execFileAsync = promisify(execFile);

const PROTECTED_PROD_HOST_PATTERNS = (
  approvedTargetsConfig.protectedProductionPatterns as readonly string[]
).map((pattern) => new RegExp(pattern, 'i'));

export interface PostgresDatabaseIsolationInfo {
  readonly databaseName: string;
  readonly pgVersion: string;
}

export interface DatabaseRunLockHandle {
  readonly runId: string;
  readonly release: () => Promise<void>;
}

export interface PostgresDatabaseAdapter {
  readonly verifyDatabaseIsolation: () => Promise<PostgresDatabaseIsolationInfo>;
  readonly acquireRunOwnershipLock: (runId: string) => Promise<DatabaseRunLockHandle>;
  readonly executeSqlStatements: (sql: string) => Promise<void>;
  readonly collectPgTelemetry: () => Promise<PgTelemetrySummary>;
  readonly verifyCleanupQuery: (sql: string) => Promise<SyntheticCleanupVerificationCounts>;
}

function validateNonProductionDbUrl(rawConnectionString: string): URL {
  const trimmed = rawConnectionString.trim();
  if (!trimmed) {
    throw new Error('PostgreSQL connection string is required for live DB lifecycle.');
  }
  const parsed = new URL(trimmed);
  if (parsed.protocol !== 'postgres:' && parsed.protocol !== 'postgresql:') {
    throw new Error(`Unsupported PostgreSQL protocol "${parsed.protocol}".`);
  }
  if (
    PROTECTED_PROD_HOST_PATTERNS.some((pat) => pat.test(parsed.hostname)) ||
    /(^|\.)exam-portal\.(vercel\.app|in|com|org)$/i.test(parsed.hostname) ||
    /(^|\.)(prod|production)\./i.test(parsed.hostname)
  ) {
    throw new Error(
      `Refusing database connection: host "${parsed.hostname}" matches a protected production pattern.`
    );
  }
  const dbName = parsed.pathname.replace(/^\/+/, '');
  if (/^prod(uction)?$/i.test(dbName)) {
    throw new Error(`Refusing database connection: database name "${dbName}" looks like production.`);
  }
  return parsed;
}

function redactDbConnectionError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  return raw.replace(/postgres(?:ql)?:\/\/[^\s'"]+/gi, 'postgresql://[REDACTED]');
}

async function defaultExecPsql(
  connectionString: string,
  sql: string,
  timeoutMs = 15_000
): Promise<string> {
  try {
    const { stdout } = await execFileAsync(
      'psql',
      [connectionString, '-X', '-v', 'ON_ERROR_STOP=1', '-t', '-A', '-c', sql],
      {
        timeout: timeoutMs,
        env: {
          ...process.env,
          PGCONNECT_TIMEOUT: '5',
        },
        maxBuffer: 4 * 1024 * 1024,
      }
    );
    return stdout.trim();
  } catch (err) {
    throw new Error(`psql execution failed: ${redactDbConnectionError(err)}`);
  }
}

// Uses standard PostgreSQL system catalogs + application tables matching load-tests/sql/pg_telemetry_probes.sql
const PG_LIVE_TELEMETRY_JSON_SQL = `
SELECT json_build_array(json_build_object(
  'active_connections', (SELECT COUNT(*)::int FROM pg_stat_activity WHERE datname = current_database()),
  'long_running_queries', (
    SELECT COUNT(*)::int FROM pg_stat_activity
    WHERE datname = current_database()
      AND state <> 'idle'
      AND query_start IS NOT NULL
      AND (clock_timestamp() - query_start) > interval '2 seconds'
  ),
  'lock_waits', (
    SELECT COUNT(*)::int FROM pg_locks l_blocked
    WHERE NOT l_blocked.granted
  ),
  'pool_num_backends', COALESCE((SELECT numbackends::int FROM pg_stat_database WHERE datname = current_database()), 0),
  'xact_rollbacks', COALESCE((SELECT xact_rollback::bigint FROM pg_stat_database WHERE datname = current_database()), 0),
  'deadlocks', COALESCE((SELECT deadlocks::bigint FROM pg_stat_database WHERE datname = current_database()), 0),
  'duplicate_active_attempts', (
    SELECT COUNT(*)::int FROM (
      SELECT user_id, paper_id FROM public.user_attempts
      WHERE status IN ('CREATED', 'IN_PROGRESS')
      GROUP BY user_id, paper_id HAVING COUNT(*) > 1
    ) d
  ),
  'duplicate_evaluations', (
    (
      SELECT COUNT(*)::int FROM (
        SELECT attempt_id FROM public.attempt_evaluations
        WHERE is_current = true GROUP BY attempt_id HAVING COUNT(*) > 1
      ) d1
    ) + (
      SELECT COUNT(*)::int FROM (
        SELECT attempt_id FROM public.attempt_evaluations
        WHERE evaluation_revision = 1 GROUP BY attempt_id HAVING COUNT(*) > 1
      ) d2
    )
  ),
  'duplicate_active_practice_sessions', (
    SELECT COUNT(*)::int FROM (
      SELECT user_id, exam_id, target_class, subject_id FROM public.student_practice_sessions
      WHERE status IN ('IN_PROGRESS', 'SUBMITTED')
      GROUP BY user_id, exam_id, target_class, subject_id HAVING COUNT(*) > 1
    ) d3
  ),
  'active_auth_sessions', (
    SELECT COUNT(*)::int FROM public.auth_sessions
    WHERE session_kind = 'student' AND revoked_at IS NULL AND expires_at > clock_timestamp()
  ),
  'has_pg_stat_statements', EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_stat_statements')
))::text;
`.trim();

export function createPsqlDatabaseAdapter(input: {
  readonly connectionString: string;
  readonly expectedDatabaseName?: string;
  readonly runSqlCommand?: (sql: string) => Promise<string>;
  readonly acquireLock?: (runId: string) => Promise<DatabaseRunLockHandle>;
}): PostgresDatabaseAdapter {
  const parsedUrl = validateNonProductionDbUrl(input.connectionString);
  const runSql = input.runSqlCommand ?? ((sql: string) => defaultExecPsql(parsedUrl.toString(), sql));

  const defaultAcquireLock = async (runId: string): Promise<DatabaseRunLockHandle> => {
    const child = spawn(
      'psql',
      [parsedUrl.toString(), '-X', '-q', '-t', '-A', '-v', 'ON_ERROR_STOP=1'],
      {
        stdio: ['pipe', 'pipe', 'pipe'],
        env: {
          ...process.env,
          PGCONNECT_TIMEOUT: '5',
        },
      }
    );

    const acquired = await new Promise<boolean>((resolve, reject) => {
      let stdoutBuf = '';
      let stderrBuf = '';
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        reject(new Error('Timed out acquiring PostgreSQL lifecycle ownership lock.'));
      }, 10_000);

      const onData = (chunk: Buffer) => {
        stdoutBuf += chunk.toString('utf8');
        const line = stdoutBuf
          .split(/\r?\n/)
          .map((s) => s.trim())
          .find((s) => s === 't' || s === 'f');
        if (line) {
          clearTimeout(timer);
          cleanupListeners();
          resolve(line === 't');
        }
      };

      const onErrData = (chunk: Buffer) => {
        stderrBuf += chunk.toString('utf8');
      };

      const onError = (err: Error) => {
        clearTimeout(timer);
        cleanupListeners();
        reject(new Error(`PostgreSQL lock session failed: ${redactDbConnectionError(err)}`));
      };

      const onExit = (code: number | null) => {
        clearTimeout(timer);
        cleanupListeners();
        reject(
          new Error(
            `PostgreSQL lock session exited unexpectedly (${code}): ${redactDbConnectionError(stderrBuf)}`
          )
        );
      };

      const cleanupListeners = () => {
        child.stdout?.off('data', onData);
        child.stderr?.off('data', onErrData);
        child.off('error', onError);
        child.off('exit', onExit);
      };

      child.stdout?.on('data', onData);
      child.stderr?.on('data', onErrData);
      child.once('error', onError);
      child.once('exit', onExit);
      child.stdin?.write(
        "SELECT pg_try_advisory_lock(hashtext('ep-load-test-db-owner'), 1);\n"
      );
    });

    if (!acquired) {
      child.kill('SIGTERM');
      throw new Error(
        `Database busy: another active load-test run already holds the PostgreSQL lifecycle ownership lock (blocking runId="${runId}").`
      );
    }

    let released = false;
    return {
      runId,
      async release() {
        if (released) return;
        released = true;
        await new Promise<void>((resolve) => {
          const killTimer = setTimeout(() => {
            child.kill('SIGKILL');
            resolve();
          }, 3000);
          child.once('exit', () => {
            clearTimeout(killTimer);
            resolve();
          });
          try {
            child.stdin?.write(
              "SELECT pg_advisory_unlock(hashtext('ep-load-test-db-owner'), 1);\n\\q\n"
            );
            child.stdin?.end();
          } catch {
            child.kill('SIGKILL');
            clearTimeout(killTimer);
            resolve();
          }
        });
      },
    };
  };

  return {
    acquireRunOwnershipLock: input.acquireLock ?? defaultAcquireLock,

    async verifyDatabaseIsolation(): Promise<PostgresDatabaseIsolationInfo> {
      const isolationSql = `SELECT json_agg(t)::text FROM (SELECT current_database() AS db_name, version() AS pg_version) t;`;
      const raw = await runSql(isolationSql);
      const rows = JSON.parse(raw) as Array<{ db_name: string; pg_version: string }>;
      const row = rows[0];
      if (!row || !row.db_name) {
        throw new Error('Failed to verify PostgreSQL current_database() during isolation check.');
      }
      if (/^prod(uction)?$/i.test(row.db_name)) {
        throw new Error(`Refusing isolated run against database "${row.db_name}".`);
      }
      if (input.expectedDatabaseName && row.db_name !== input.expectedDatabaseName) {
        throw new Error(
          `Connected database "${row.db_name}" does not match expected isolated database "${input.expectedDatabaseName}".`
        );
      }
      return {
        databaseName: row.db_name,
        pgVersion: row.pg_version,
      };
    },

    async executeSqlStatements(sql: string): Promise<void> {
      await runSql(sql);
    },

    async collectPgTelemetry(): Promise<PgTelemetrySummary> {
      try {
        const raw = await runSql(PG_LIVE_TELEMETRY_JSON_SQL);
        const rows = JSON.parse(raw) as Array<{
          active_connections: number;
          long_running_queries: number;
          lock_waits: number;
          pool_num_backends: number;
          xact_rollbacks: number;
          deadlocks: number;
          duplicate_active_attempts: number;
          duplicate_evaluations: number;
          duplicate_active_practice_sessions: number;
          active_auth_sessions: number;
          has_pg_stat_statements: boolean;
        }>;
        const row = rows[0];
        if (!row || typeof row.active_connections !== 'number') {
          throw new Error('Malformed PostgreSQL telemetry probe payload.');
        }
        return {
          activeConnections: Number(row.active_connections),
          longRunningQueries: Number(row.long_running_queries),
          lockWaits: Number(row.lock_waits),
          poolNumBackends: Number(row.pool_num_backends),
          xactRollbacks: Number(row.xact_rollbacks),
          deadlocks: Number(row.deadlocks),
          duplicateActiveAttempts: Number(row.duplicate_active_attempts),
          duplicateEvaluations: Number(row.duplicate_evaluations),
          duplicateActivePracticeSessions: Number(row.duplicate_active_practice_sessions),
          activeAuthSessions: Number(row.active_auth_sessions),
          pgStatStatementsStatus: row.has_pg_stat_statements ? 'AVAILABLE' : 'UNMEASURED',
          databaseErrors: [],
        };
      } catch (err) {
        return {
          activeConnections: null,
          longRunningQueries: null,
          lockWaits: null,
          poolNumBackends: null,
          xactRollbacks: null,
          deadlocks: null,
          duplicateActiveAttempts: null,
          duplicateEvaluations: null,
          duplicateActivePracticeSessions: null,
          activeAuthSessions: null,
          pgStatStatementsStatus: 'UNMEASURED',
          databaseErrors: [redactDbConnectionError(err)],
        };
      }
    },

    async verifyCleanupQuery(verificationSql: string): Promise<SyntheticCleanupVerificationCounts> {
      const cleanBody = verificationSql
        .split(/\r?\n/)
        .filter((l) => !/^\s*--/.test(l))
        .join('\n')
        .replace(/;\s*$/, '');
      const wrappedSql = `SELECT row_to_json(v)::text FROM (${cleanBody}) v;`;
      const raw = await runSql(wrappedSql);
      const parsed = JSON.parse(raw) as SyntheticCleanupVerificationCounts;
      return parsed;
    },
  };
}
