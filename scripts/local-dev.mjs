#!/usr/bin/env node
import { spawn, spawnSync } from 'node:child_process';
import { createJiti } from 'jiti';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';

const repoRoot = process.cwd();
const stateRoot = path.join(repoRoot, '.local-dev');
const pidDir = path.join(stateRoot, 'pids');
const logDir = path.join(stateRoot, 'logs');
const tmpDir = path.join(stateRoot, 'tmp');
const stateFile = path.join(stateRoot, 'state.json');
const composeFile = path.join(repoRoot, 'infra', 'local', 'docker-compose.local.yml');
const seedBaselineFile = path.join(repoRoot, 'infra', 'local', 'seed-baseline.sql');

const jiti = createJiti(import.meta.url, { alias: { '@': repoRoot } });
const {
  buildLocalDevEnvTemplate,
  loadMergedLocalEnv,
  redactLocalSecrets,
  resolvePythonVenvPaths,
  validateLocalEnvironment,
} = jiti(path.resolve(repoRoot, 'src/infrastructure/localDev/localEnv.ts'));
const {
  runDevDown,
  runDevReset,
  runDevStatus,
  runDevUp,
} = jiti(path.resolve(repoRoot, 'src/infrastructure/localDev/localRuntime.ts'));

function ensureDirs() {
  fs.mkdirSync(pidDir, { recursive: true });
  fs.mkdirSync(logDir, { recursive: true });
  fs.mkdirSync(tmpDir, { recursive: true });
}

function execChecked(cmd, args, opts = {}) {
  const res = spawnSync(cmd, args, {
    cwd: opts.cwd || repoRoot,
    env: opts.env || process.env,
    encoding: 'utf8',
    input: opts.input,
    stdio: opts.stdio || 'pipe',
  });
  if (res.error) {
    throw res.error;
  }
  if (res.status !== 0) {
    const stderr = (res.stderr || '').trim();
    const stdout = (res.stdout || '').trim();
    throw new Error(stderr || stdout || `${cmd} ${args.join(' ')} exited with code ${res.status}`);
  }
  return res.stdout || '';
}

function composeArgs(extraArgs, withWorkerProfile = false) {
  const args = ['compose', '-f', composeFile];
  if (withWorkerProfile) {
    args.push('--profile', 'worker-docker');
  }
  args.push(...extraArgs);
  return args;
}

function getManagedContainersRunning() {
  const res = spawnSync('docker', composeArgs(['ps', '--services', '--status', 'running'], true), {
    cwd: repoRoot,
    encoding: 'utf8',
    stdio: 'pipe',
  });
  if (res.status !== 0) return new Set();
  return new Set(
    (res.stdout || '')
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean)
  );
}

async function probeTcpPortOpen(port) {
  return new Promise((resolve) => {
    const socket = net.connect({ host: '127.0.0.1', port });
    const done = (inUse) => {
      socket.destroy();
      resolve(inUse);
    };
    socket.setTimeout(500);
    socket.once('connect', () => done(true));
    socket.once('timeout', () => done(false));
    socket.once('error', () => done(false));
  });
}

function createRealRuntimeDeps(mergedEnv) {
  ensureDirs();
  const childEnv = { ...process.env, ...mergedEnv };
  const pgDb = mergedEnv.LOCAL_PG_DATABASE || 'exam_portal_local';
  const webPort = Number(mergedEnv.LOCAL_WEB_PORT || 3000);
  const workerPort = Number(mergedEnv.INGESTION_HEALTH_PORT || 8081);
  const gatewayPort = Number(mergedEnv.LOCAL_SUPABASE_PORT || 54321);

  return {
    env: mergedEnv,
    checkDockerAvailable: async () => {
      const res = spawnSync('docker', ['info', '--format', '{{.ServerVersion}}'], {
        encoding: 'utf8',
        stdio: 'pipe',
      });
      if (res.status === 0) {
        return { ok: true, serverVersion: (res.stdout || '').trim() };
      }
      const errText = (res.stderr || res.stdout || '').trim();
      return {
        ok: false,
        reason: `Docker daemon is not running or unreachable (${errText || 'unknown error'}). Start Docker Desktop (e.g., 'docker desktop start' on Windows/WSL) and retry.`,
      };
    },
    composeUpInfra: async () => {
      execChecked('docker', composeArgs(['up', '-d', 'postgres', 'auth', 'rest', 'storage', 'supabase-gateway']), {
        env: childEnv,
        stdio: 'inherit',
      });
    },
    composeStop: async (removeVolumes) => {
      const action = removeVolumes ? ['down', '-v', '--remove-orphans'] : ['stop'];
      execChecked('docker', composeArgs(action, true), {
        env: childEnv,
        stdio: 'inherit',
      });
    },
    composeStartWorker: async () => {
      execChecked(
        'docker',
        composeArgs(['up', '-d', '--build', 'ingestion-worker'], true),
        { env: childEnv, stdio: 'inherit' }
      );
    },
    composeStopWorker: async () => {
      execChecked(
        'docker',
        composeArgs(['stop', 'ingestion-worker'], true),
        { env: childEnv, stdio: 'inherit' }
      );
    },
    isDockerInfraRunning: () => {
      const running = getManagedContainersRunning();
      return running.has('postgres') || running.has('supabase-gateway');
    },
    isDockerWorkerRunning: () => {
      return getManagedContainersRunning().has('ingestion-worker');
    },
    isPortInUse: async (port) => probeTcpPortOpen(port),
    waitForDatabaseReady: async () => {
      for (let i = 0; i < 30; i++) {
        const res = spawnSync(
          'docker',
          composeArgs(['exec', '-T', 'postgres', 'pg_isready', '-U', 'postgres', '-d', pgDb]),
          { env: childEnv, encoding: 'utf8', stdio: 'pipe' }
        );
        if (res.status === 0) {
          return { ok: true };
        }
        await new Promise((r) => setTimeout(r, 1500));
      }
      return { ok: false, reason: `PostgreSQL container did not become healthy for database '${pgDb}'.` };
    },
    waitForSupabaseGatewayReady: async () => {
      const headers = {
        apikey: mergedEnv.NEXT_PUBLIC_SUPABASE_ANON_KEY || '',
        Authorization: `Bearer ${mergedEnv.SUPABASE_SERVICE_ROLE_KEY || ''}`,
      };
      for (let i = 0; i < 30; i++) {
        try {
          const [gwRes, authRes, restRes, storageRes] = await Promise.all([
            fetch(`http://127.0.0.1:${gatewayPort}/health`),
            fetch(`http://127.0.0.1:${gatewayPort}/auth/v1/health`),
            fetch(`http://127.0.0.1:${gatewayPort}/rest/v1/`, { headers }),
            fetch(`http://127.0.0.1:${gatewayPort}/storage/v1/bucket`, { headers }),
          ]);
          if (gwRes.ok && authRes.ok && restRes.ok && storageRes.ok) {
            return { ok: true };
          }
        } catch {
          // Retry until deadline
        }
        await new Promise((r) => setTimeout(r, 1500));
      }
      return {
        ok: false,
        reason: `Local Supabase gateway on http://127.0.0.1:${gatewayPort} did not pass health/rest/auth/storage probes.`,
      };
    },
    runMigrations: async () => {
      const batchSqlPath = path.join(tmpDir, 'local_apply_batch.sql');
      try {
        execChecked(process.execPath, [
          path.join(repoRoot, 'scripts', 'build-staging-migration-batch.mjs'),
          path.join(repoRoot, 'supabase', 'migrations'),
          batchSqlPath,
        ]);
        const sqlBytes = fs.readFileSync(batchSqlPath, 'utf8');
        execChecked(
          'docker',
          composeArgs(['exec', '-T', 'postgres', 'psql', '-U', 'postgres', '-d', pgDb, '-v', 'ON_ERROR_STOP=1']),
          { env: childEnv, input: sqlBytes }
        );
      } finally {
        if (fs.existsSync(batchSqlPath)) {
          fs.rmSync(batchSqlPath, { force: true });
        }
      }
    },
    seedBaselineIfEmpty: async () => {
      const stateRow = execChecked(
        'docker',
        composeArgs([
          'exec',
          '-T',
          'postgres',
          'psql',
          '-U',
          'postgres',
          '-d',
          pgDb,
          '-t',
          '-A',
          '-c',
          "SELECT (SELECT COUNT(*) FROM public.exams)::text || ',' || (SELECT COUNT(*) FROM public.questions)::text || ',' || (SELECT COUNT(*) FROM public.question_answer_keys WHERE is_current = true)::text;",
        ]),
        { env: childEnv }
      ).trim();

      const [examsCount, questionsCount, keysCount] = stateRow.split(',').map(Number);
      if (examsCount > 0 && questionsCount > 0 && keysCount === 0) {
        throw new Error(
          'Database is in an inconsistent partial state (questions exist without current answer keys). Run `npm run dev:reset -- --yes` to restore a clean local database.'
        );
      }
      if (examsCount > 0 && questionsCount > 0) {
        return { seeded: false };
      }

      const seedSql = fs.readFileSync(seedBaselineFile, 'utf8');
      execChecked(
        'docker',
        composeArgs(['exec', '-T', 'postgres', 'psql', '-U', 'postgres', '-d', pgDb, '-v', 'ON_ERROR_STOP=1']),
        { env: childEnv, input: seedSql }
      );
      return { seeded: true };
    },
    reloadPostgrestSchema: async () => {
      execChecked(
        'docker',
        composeArgs([
          'exec',
          '-T',
          'postgres',
          'psql',
          '-U',
          'postgres',
          '-d',
          pgDb,
          '-v',
          'ON_ERROR_STOP=1',
          '-c',
          "NOTIFY pgrst, 'reload schema'; NOTIFY pgrst, 'reload config';",
        ]),
        { env: childEnv }
      );
      const headers = {
        apikey: mergedEnv.NEXT_PUBLIC_SUPABASE_ANON_KEY || '',
        Authorization: `Bearer ${mergedEnv.NEXT_PUBLIC_SUPABASE_ANON_KEY || ''}`,
      };
      for (let i = 0; i < 15; i++) {
        try {
          const res = await fetch(`http://127.0.0.1:${gatewayPort}/rest/v1/exams?select=id&limit=1`, { headers });
          if (res.ok) return;
        } catch {
          // Retry briefly for PostgREST schema reload
        }
        await new Promise((r) => setTimeout(r, 300));
      }
      throw new Error('PostgREST schema cache did not expose public.exams after migration.');
    },
    readSessionState: () => {
      if (!fs.existsSync(stateFile)) return null;
      try {
        return JSON.parse(fs.readFileSync(stateFile, 'utf8'));
      } catch {
        return null;
      }
    },
    writeSessionState: (state) => {
      ensureDirs();
      fs.writeFileSync(stateFile, JSON.stringify(state, null, 2), 'utf8');
    },
    clearSessionState: () => {
      fs.rmSync(stateFile, { force: true });
    },
    preparePythonVenv: async () => {
      const ingestionDir = path.join(repoRoot, 'ingestion');
      const venvDir = path.join(ingestionDir, '.venv');
      const { pythonBin, pipBin } = resolvePythonVenvPaths(venvDir, process.platform);

      if (!fs.existsSync(pythonBin)) {
        const pyExe = process.platform === 'win32' ? 'python' : 'python3';
        execChecked(pyExe, ['-m', 'venv', venvDir], { cwd: ingestionDir, stdio: 'inherit' });
      }

      const verifyRes = spawnSync(
        pythonBin,
        ['-c', 'import google.genai, pdf2image, PIL, pydantic, psycopg2, httpx, pytest'],
        { cwd: ingestionDir, encoding: 'utf8', stdio: 'pipe' }
      );
      if (verifyRes.status !== 0) {
        execChecked(pipBin, ['install', '-r', 'requirements.txt'], {
          cwd: ingestionDir,
          stdio: 'inherit',
        });
      }

      const whichCmd = process.platform === 'win32' ? 'where' : 'which';
      const popplerCheck = spawnSync(whichCmd, ['pdftoppm'], { stdio: 'pipe' });
      const pdfInfoCheck = spawnSync(whichCmd, ['pdfinfo'], { stdio: 'pipe' });
      const hasHostPoppler = popplerCheck.status === 0 && pdfInfoCheck.status === 0;
      return { pythonBin, hasHostPoppler };
    },
    spawnManagedProcess: async (spec) => {
      const logFile = path.join(logDir, `${spec.name}.log`);
      const outFd = fs.openSync(logFile, 'a');
      const child = spawn(spec.command, [...spec.args], {
        cwd: path.resolve(repoRoot, spec.cwd),
        env: { ...process.env, ...spec.env },
        detached: true,
        stdio: ['ignore', outFd, outFd],
      });
      child.unref();
      fs.closeSync(outFd);
      if (!child.pid) {
        throw new Error(`Failed to spawn managed process '${spec.name}'.`);
      }
      return { pid: child.pid };
    },
    readManagedPid: (name) => {
      const pidFile = path.join(pidDir, `${name}.pid`);
      if (!fs.existsSync(pidFile)) return null;
      const num = Number(fs.readFileSync(pidFile, 'utf8').trim());
      return Number.isInteger(num) && num > 0 ? num : null;
    },
    writeManagedPid: (name, pid) => {
      fs.writeFileSync(path.join(pidDir, `${name}.pid`), `${pid}\n`, 'utf8');
    },
    removeManagedPid: (name) => {
      fs.rmSync(path.join(pidDir, `${name}.pid`), { force: true });
    },
    isPidAlive: (pid) => {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    },
    signalPid: (pid, signal) => {
      try {
        if (process.platform !== 'win32') {
          try {
            process.kill(-pid, signal);
            return true;
          } catch {
            // Fall through to direct PID signal if not group leader
          }
        }
        process.kill(pid, signal);
        return true;
      } catch {
        return false;
      }
    },
    probeHttpReady: async (service) => {
      const url =
        service === 'worker'
          ? `http://127.0.0.1:${workerPort}/ready`
          : `http://127.0.0.1:${webPort}/api/ready`;
      try {
        const res = await fetch(url);
        const body = await res.json().catch(() => ({}));
        if (service === 'worker') {
          const ok =
            res.ok &&
            body?.ready === true &&
            body?.hasError === false &&
            Number(body?.consecutiveFailures ?? 0) === 0;
          return {
            ok,
            status: res.status,
            body,
            reason: ok ? undefined : `Worker /ready status=${res.status} ready=${body?.ready} hasError=${body?.hasError}`,
          };
        }
        const ok = res.ok && body?.status === 'ready' && body?.checks?.databaseReachable === true;
        return {
          ok,
          status: res.status,
          body,
          reason: ok ? undefined : `Web /api/ready status=${res.status} checks=${JSON.stringify(body?.checks ?? {})}`,
        };
      } catch (err) {
        return { ok: false, reason: err instanceof Error ? err.message : String(err) };
      }
    },
    readLogsTail: (service, lines = 25) => {
      const logFile = path.join(logDir, `${service}.log`);
      if (fs.existsSync(logFile)) {
        const all = fs.readFileSync(logFile, 'utf8').split(/\r?\n/);
        return all.slice(-lines).join('\n');
      }
      if (service === 'worker' && getManagedContainersRunning().has('ingestion-worker')) {
        const res = spawnSync(
          'docker',
          composeArgs(['logs', '--tail', String(lines), 'ingestion-worker'], true),
          { env: childEnv, encoding: 'utf8', stdio: 'pipe' }
        );
        return (res.stdout || res.stderr || '').trim();
      }
      return '';
    },
  };
}

async function waitForRealReady(fn) {
  let last = { ok: false, reason: 'No response' };
  for (let i = 0; i < 60; i++) {
    last = await fn();
    if (last.ok) return last;
    await new Promise((r) => setTimeout(r, 1000));
  }
  return last;
}

function handleInitEnv() {
  const envLocalPath = path.join(repoRoot, '.env.local');
  const force = process.argv.includes('--force');
  if (fs.existsSync(envLocalPath) && !force) {
    console.log('.env.local already exists (pass --force to regenerate).');
    return;
  }
  fs.writeFileSync(envLocalPath, buildLocalDevEnvTemplate(), { encoding: 'utf8', mode: 0o600 });
  console.log(
    'Generated .env.local with loopback-only Supabase/PostgreSQL keys. Set GEMINI_API_KEY in .env.local before running ingestion (or pass --skip-worker to dev:up).'
  );
}

function handleLogs() {
  ensureDirs();
  const target = process.argv[3] || 'all';
  const follow = process.argv.includes('-f') || process.argv.includes('--follow');
  const files = [];
  if (target === 'all' || target === 'web') {
    const p = path.join(logDir, 'web.log');
    if (fs.existsSync(p)) files.push(['web', p]);
  }
  if (target === 'all' || target === 'worker') {
    const p = path.join(logDir, 'worker.log');
    if (fs.existsSync(p)) files.push(['worker', p]);
  }

  for (const [label, filePath] of files) {
    console.log(`=== ${label} (${path.relative(repoRoot, filePath)}) ===`);
    const lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/).slice(-40);
    console.log(lines.join('\n'));
  }

  if (target === 'all' || target === 'infra' || target === 'worker') {
    const args = follow
      ? composeArgs(['logs', '-f', '--tail', '40'], true)
      : composeArgs(['logs', '--tail', '40'], true);
    spawnSync('docker', args, { cwd: repoRoot, stdio: 'inherit' });
  }
}

async function main() {
  const command = process.argv[2] || 'status';
  if (command === 'init-env') {
    handleInitEnv();
    return;
  }
  if (command === 'logs') {
    handleLogs();
    return;
  }

  const mergedEnv = loadMergedLocalEnv(repoRoot, process.env);
  const deps = createRealRuntimeDeps(mergedEnv);
  const skipWorker = process.argv.includes('--skip-worker');

  if (command === 'up') {
    const runtimeIdx = process.argv.indexOf('--worker-runtime');
    const workerRuntime =
      runtimeIdx >= 0 && process.argv[runtimeIdx + 1] ? process.argv[runtimeIdx + 1] : undefined;
    const result = await runDevUp(deps, {
      skipWorker,
      workerRuntime,
      waitForReady: waitForRealReady,
    });
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  if (command === 'status') {
    const result = await runDevStatus(deps);
    console.log(JSON.stringify(result, null, 2));
    if (result.overall !== 'HEALTHY') {
      process.exitCode = 1;
    }
    return;
  }

  if (command === 'down') {
    const result = await runDevDown(deps);
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  if (command === 'reset') {
    const confirmed =
      process.argv.includes('--yes') || process.argv.includes('--confirm-local-reset');
    const result = await runDevReset(deps, { confirmed, skipWorker });
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  if (command === 'validate-env') {
    const validation = validateLocalEnvironment(mergedEnv, { requireWorkerVars: !skipWorker });
    console.log(redactLocalSecrets(JSON.stringify(validation, null, 2), mergedEnv));
    if (!validation.valid) process.exit(1);
    return;
  }

  console.error('Usage: node scripts/local-dev.mjs <init-env|up|down|status|logs|reset|validate-env>');
  process.exit(2);
}

main().catch((err) => {
  const merged = loadMergedLocalEnv(repoRoot, process.env);
  const msg = err instanceof Error ? err.message : String(err);
  console.error(redactLocalSecrets(msg, merged));
  process.exit(1);
});
