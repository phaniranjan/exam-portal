import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  buildLocalDevEnvTemplate,
  redactLocalSecrets,
  validateLocalEnvironment,
  type LocalEnvInput,
} from '@/src/infrastructure/localDev/localEnv';
import {
  runDevDown,
  runDevReset,
  runDevStatus,
  runDevUp,
  type LocalRuntimeDeps,
} from '@/src/infrastructure/localDev/localRuntime';

const repoRoot = process.cwd();

function validLocalEnv(overrides: Partial<LocalEnvInput> = {}): LocalEnvInput {
  return {
    APP_ENV: 'local',
    NODE_ENV: 'development',
    APP_ORIGIN: 'http://127.0.0.1:3000',
    NEXT_PUBLIC_APP_URL: 'http://127.0.0.1:3000',
    NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:54321',
    NEXT_PUBLIC_SUPABASE_ANON_KEY: 'local-anon-jwt-key-0123456789abcdef',
    SUPABASE_SERVICE_ROLE_KEY: 'local-service-role-jwt-key-0123456789abcdef',
    STUDENT_SESSION_SECRET: 'local-dev-student-session-secret-0123456789',
    LOCAL_JWT_SECRET: 'local-dev-supabase-jwt-signing-secret-012345',
    LOCAL_PG_PASSWORD: 'local_dev_postgres_pw',
    DATABASE_URL: 'postgresql://postgres:local_dev_postgres_pw@127.0.0.1:54322/exam_portal_local',
    ALLOW_UNAUTHENTICATED_DEMO: 'false',
    GEMINI_API_KEY: 'AIzaSyLocalTestPlaceholderKeyValue12345',
    GEMINI_MODEL: 'gemini-3.8-flash',
    INGESTION_HEALTH_PORT: '8081',
    LOCAL_WEB_PORT: '3000',
    LOCAL_SUPABASE_PORT: '54321',
    LOCAL_PG_PORT: '54322',
    ...overrides,
  };
}

function createFakeRuntimeDeps(overrides: Partial<LocalRuntimeDeps> = {}): {
  deps: LocalRuntimeDeps;
  calls: string[];
  signalsSent: Array<{ pid: number; signal: string }>;
} {
  const calls: string[] = [];
  const signalsSent: Array<{ pid: number; signal: string }> = [];
  const pids = new Map<string, number>();

  const deps: LocalRuntimeDeps = {
    env: validLocalEnv(),
    checkDockerAvailable: vi.fn(async () => {
      calls.push('docker:check');
      return { ok: true, serverVersion: '29.10.1' };
    }),
    composeUpInfra: vi.fn(async () => {
      calls.push('compose:up-infra');
    }),
    composeStop: vi.fn(async (removeVolumes: boolean) => {
      calls.push(removeVolumes ? 'compose:down-volumes' : 'compose:stop');
    }),
    composeStartWorker: vi.fn(async () => {
      calls.push('compose:start-worker');
    }),
    isPortInUse: vi.fn(async () => false),
    waitForDatabaseReady: vi.fn(async () => {
      calls.push('db:ready');
      return { ok: true };
    }),
    waitForSupabaseGatewayReady: vi.fn(async () => {
      calls.push('supabase:ready');
      return { ok: true };
    }),
    runMigrations: vi.fn(async () => {
      calls.push('db:migrate');
    }),
    seedBaselineIfEmpty: vi.fn(async () => {
      calls.push('db:seed-if-empty');
      return { seeded: true };
    }),
    preparePythonVenv: vi.fn(async () => {
      calls.push('python:prepare-venv');
      return { pythonBin: '/repo/ingestion/.venv/bin/python', hasHostPoppler: true };
    }),
    spawnManagedProcess: vi.fn(async (spec) => {
      calls.push(`process:spawn:${spec.name}`);
      const pid = spec.name === 'worker' ? 41001 : 42001;
      pids.set(spec.name, pid);
      return { pid };
    }),
    readManagedPid: vi.fn((name) => pids.get(name) ?? null),
    writeManagedPid: vi.fn((name, pid) => {
      pids.set(name, pid);
    }),
    removeManagedPid: vi.fn((name) => {
      pids.delete(name);
    }),
    isPidAlive: vi.fn((pid) => Array.from(pids.values()).includes(pid)),
    signalPid: vi.fn((pid, signal) => {
      signalsSent.push({ pid, signal });
      if (signal === 'SIGTERM' || signal === 'SIGKILL') {
        for (const [k, v] of pids.entries()) {
          if (v === pid) pids.delete(k);
        }
      }
      return true;
    }),
    probeHttpReady: vi.fn(async (service) => {
      calls.push(`http:ready:${service}`);
      return { ok: true, status: 200, body: { ready: true } };
    }),
    readLogsTail: vi.fn(() => ''),
    ...overrides,
  };

  return { deps, calls, signalsSent };
}

describe('Unified Local Development Environment (TDD)', () => {
  it('defines package.json dev lifecycle scripts, complete .env.example, and minimal Compose topology', () => {
    const pkg = JSON.parse(readFileSync(path.join(repoRoot, 'package.json'), 'utf8')) as {
      scripts: Record<string, string>;
    };
    expect(pkg.scripts['dev:up']).toBeDefined();
    expect(pkg.scripts['dev:down']).toBeDefined();
    expect(pkg.scripts['dev:status']).toBeDefined();
    expect(pkg.scripts['dev:logs']).toBeDefined();
    expect(pkg.scripts['dev:reset']).toBeDefined();

    const envExample = readFileSync(path.join(repoRoot, '.env.example'), 'utf8');
    expect(envExample).toContain('DATABASE_URL=');
    expect(envExample).toContain('STUDENT_SESSION_SECRET=');
    expect(envExample).toContain('GEMINI_API_KEY=');
    expect(envExample).toContain('LOCAL_JWT_SECRET=');
    expect(envExample).not.toMatch(/eyJhbGciOi/);

    const composePath = path.join(repoRoot, 'infra/local/docker-compose.local.yml');
    expect(existsSync(composePath)).toBe(true);
    const composeYml = readFileSync(composePath, 'utf8');
    expect(composeYml).toContain('postgres:16');
    expect(composeYml).toContain('supabase/gotrue');
    expect(composeYml).toContain('postgrest/postgrest');
    expect(composeYml).toContain('supabase/storage-api');
    expect(composeYml).not.toContain('realtime');
    expect(composeYml).not.toContain('logflare');
  });

  it('rejects missing environment variables, secret reuse, and Gemini key exposure in NEXT_PUBLIC_*', () => {
    const missing = validateLocalEnvironment(
      validLocalEnv({
        DATABASE_URL: '',
        SUPABASE_SERVICE_ROLE_KEY: '',
        STUDENT_SESSION_SECRET: 'short',
        GEMINI_API_KEY: '',
      })
    );
    expect(missing.valid).toBe(false);
    expect(missing.errors.join('\n')).toMatch(/DATABASE_URL/);
    expect(missing.errors.join('\n')).toMatch(/SUPABASE_SERVICE_ROLE_KEY/);
    expect(missing.errors.join('\n')).toMatch(/STUDENT_SESSION_SECRET/);
    expect(missing.errors.join('\n')).toMatch(/GEMINI_API_KEY/);

    const leaked = validateLocalEnvironment(
      validLocalEnv({
        NEXT_PUBLIC_APP_URL: 'http://127.0.0.1:3000?k=AIzaSyLocalTestPlaceholderKeyValue12345',
      })
    );
    expect(leaked.valid).toBe(false);
    expect(leaked.errors.join('\n')).toMatch(/GEMINI_API_KEY/i);
  });

  it('protects against production and remote database/Supabase targets in local configuration', () => {
    const prodDb = validateLocalEnvironment(
      validLocalEnv({
        DATABASE_URL: 'postgresql://postgres:pw@db.prod.supabase.co:5432/postgres?sslmode=require',
        NEXT_PUBLIC_SUPABASE_URL: 'https://exam-portal.in',
      })
    );
    expect(prodDb.valid).toBe(false);
    expect(prodDb.errors.join('\n')).toMatch(/loopback|production|remote/i);

    const remoteDb = validateLocalEnvironment(
      validLocalEnv({
        DATABASE_URL: 'postgresql://postgres:pw@db.staging-project.supabase.co:5432/postgres',
      })
    );
    expect(remoteDb.valid).toBe(false);
    expect(remoteDb.errors.join('\n')).toMatch(/loopback|remote|DATABASE_URL/i);
  });

  it('redacts sensitive credentials from local diagnostics and generates non-committed local templates', () => {
    const env = validLocalEnv();
    const raw = `fail url=${env.DATABASE_URL} key=${env.GEMINI_API_KEY} srv=${env.SUPABASE_SERVICE_ROLE_KEY}`;
    const safe = redactLocalSecrets(raw, env);
    expect(safe).not.toContain(env.LOCAL_PG_PASSWORD!);
    expect(safe).not.toContain(env.GEMINI_API_KEY!);
    expect(safe).not.toContain(env.SUPABASE_SERVICE_ROLE_KEY!);

    const generated = buildLocalDevEnvTemplate();
    expect(generated).toContain('APP_ENV=local');
    expect(generated).toContain('127.0.0.1:54321');
    expect(generated).toContain('127.0.0.1:54322');
    expect(generated).toContain('replace-with-your-gemini-api-key');
    expect(validateLocalEnvironment(parseBasicEnv(generated)).valid).toBe(false);
    expect(validateLocalEnvironment(parseBasicEnv(generated), { requireWorkerVars: false }).valid).toBe(true);
    expect(validateLocalEnvironment({
      ...parseBasicEnv(generated),
      GEMINI_API_KEY: 'AIzaSyLocalTestPlaceholderKeyValue12345',
    }).valid).toBe(true);
  });

  it('fails closed when Docker dependency is unavailable or database fails readiness', async () => {
    const dockerDown = createFakeRuntimeDeps({
      checkDockerAvailable: vi.fn(async () => ({
        ok: false,
        reason: 'Docker daemon is not running.',
      })),
    });
    await expect(runDevUp(dockerDown.deps)).rejects.toThrow(/Docker daemon is not running/i);
    expect(dockerDown.deps.composeUpInfra).not.toHaveBeenCalled();

    const dbNotReady = createFakeRuntimeDeps({
      waitForDatabaseReady: vi.fn(async () => ({
        ok: false,
        reason: 'PostgreSQL did not become ready on 127.0.0.1:54322.',
      })),
    });
    await expect(runDevUp(dbNotReady.deps)).rejects.toThrow(/PostgreSQL did not become ready/i);
    expect(dbNotReady.deps.runMigrations).not.toHaveBeenCalled();
  });

  it('aborts startup cleanly on port conflicts without overwriting or killing foreign processes', async () => {
    const portBusy = createFakeRuntimeDeps({
      isPortInUse: vi.fn(async (port) => port === 3000),
    });

    await expect(runDevUp(portBusy.deps)).rejects.toThrow(/3000.*in use|port conflict/i);
    expect(portBusy.deps.composeUpInfra).not.toHaveBeenCalled();
    expect(portBusy.deps.spawnManagedProcess).not.toHaveBeenCalled();
  });

  it('propagates migration failures before starting worker or Next.js', async () => {
    const migFail = createFakeRuntimeDeps({
      runMigrations: vi.fn(async () => {
        throw new Error('Migration 024 checksum drift detected');
      }),
    });

    await expect(runDevUp(migFail.deps)).rejects.toThrow(/Migration 024 checksum drift/);
    expect(migFail.deps.spawnManagedProcess).not.toHaveBeenCalled();
    expect(migFail.deps.composeStartWorker).not.toHaveBeenCalled();
  });

  it('cleans up spawned worker on worker readiness failure and rejects Next.js startup failure', async () => {
    const workerCrash = createFakeRuntimeDeps({
      probeHttpReady: vi.fn(async (service) =>
        service === 'worker'
          ? { ok: false, status: 503, reason: 'Worker failed database cycle' }
          : { ok: true, status: 200 }
      ),
    });

    await expect(
      runDevUp(workerCrash.deps, { waitForReady: (fn) => fn() })
    ).rejects.toThrow(/Worker failed database cycle/);
    expect(workerCrash.signalsSent.some((s) => s.pid === 41001 && s.signal === 'SIGTERM')).toBe(true);
    expect(workerCrash.calls).not.toContain('process:spawn:web');

    const webCrash = createFakeRuntimeDeps({
      probeHttpReady: vi.fn(async (service) =>
        service === 'web'
          ? { ok: false, status: 503, reason: 'Web /api/ready databaseReachable=false' }
          : { ok: true, status: 200 }
      ),
    });

    await expect(
      runDevUp(webCrash.deps, { waitForReady: (fn) => fn() })
    ).rejects.toThrow(/Web \/api\/ready databaseReachable=false/);
    expect(webCrash.signalsSent.some((s) => s.pid === 42001 && s.signal === 'SIGTERM')).toBe(true);
    expect(webCrash.signalsSent.some((s) => s.pid === 41001 && s.signal === 'SIGTERM')).toBe(true);
  });

  it('starts services in dependency order, supports idempotent re-runs, reports status, and shuts down gracefully', async () => {
    const { deps, calls, signalsSent } = createFakeRuntimeDeps();

    const first = await runDevUp(deps);
    expect(first.status).toBe('RUNNING');
    expect(calls.indexOf('compose:up-infra')).toBeLessThan(calls.indexOf('db:ready'));
    expect(calls.indexOf('db:ready')).toBeLessThan(calls.indexOf('db:migrate'));
    expect(calls.indexOf('db:migrate')).toBeLessThan(calls.indexOf('process:spawn:worker'));
    expect(calls.indexOf('process:spawn:worker')).toBeLessThan(calls.indexOf('process:spawn:web'));

    // Second run: already running processes are reused without spawning duplicates
    const second = await runDevUp(deps);
    expect(second.status).toBe('RUNNING');
    expect(second.reusedProcesses).toEqual(['worker', 'web']);
    expect(calls.filter((c) => c === 'process:spawn:worker')).toHaveLength(1);
    expect(calls.filter((c) => c === 'process:spawn:web')).toHaveLength(1);

    const status = await runDevStatus(deps);
    expect(status.overall).toBe('HEALTHY');
    expect(status.services.web.ready).toBe(true);
    expect(status.services.worker.ready).toBe(true);

    const down = await runDevDown(deps);
    expect(down.stoppedProcesses).toEqual(['web', 'worker']);
    expect(signalsSent).toEqual(
      expect.arrayContaining([
        { pid: 42001, signal: 'SIGTERM' },
        { pid: 41001, signal: 'SIGTERM' },
      ])
    );
    expect(calls).toContain('compose:stop');
    expect(calls).not.toContain('compose:down-volumes');
  });

  it('refuses dev:reset without explicit confirmation and rejects non-local reset targets', async () => {
    const { deps, calls } = createFakeRuntimeDeps();
    await expect(runDevReset(deps, { confirmed: false })).rejects.toThrow(/confirmation|--yes/i);
    expect(calls).not.toContain('compose:down-volumes');

    const unsafe = createFakeRuntimeDeps({
      env: validLocalEnv({
        DATABASE_URL: 'postgresql://postgres:pw@db.prod.supabase.co:5432/postgres',
      }),
    });
    await expect(runDevReset(unsafe.deps, { confirmed: true })).rejects.toThrow(/loopback|production/i);

    const okReset = await runDevReset(deps, { confirmed: true });
    expect(okReset.status).toBe('RESET_COMPLETE');
    expect(calls).toContain('compose:down-volumes');
    expect(calls).toContain('db:migrate');
    expect(calls).toContain('db:seed-if-empty');
  });

  it('executes scripts/local-dev.mjs validate-env cleanly via Node without tsconfig alias errors', async () => {
    const { execFileSync } = await import('node:child_process');
    const env = validLocalEnv();
    const out = execFileSync(process.execPath, [path.join(repoRoot, 'scripts/local-dev.mjs'), 'validate-env'], {
      cwd: repoRoot,
      env: { ...process.env, ...env } as NodeJS.ProcessEnv,
      encoding: 'utf8',
    });
    const parsed = JSON.parse(out) as { valid: boolean; ports: { web: number; postgres: number } };
    expect(parsed.valid).toBe(true);
    expect(parsed.ports.web).toBe(3000);
    expect(parsed.ports.postgres).toBe(54322);
    expect(out).not.toContain(env.SUPABASE_SERVICE_ROLE_KEY!);
    expect(out).not.toContain(env.GEMINI_API_KEY!);
  });
});

function parseBasicEnv(raw: string): LocalEnvInput {
  const out: Record<string, string> = {};
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq > 0) {
      out[trimmed.slice(0, eq).trim()] = trimmed.slice(eq + 1).trim();
    }
  }
  return out;
}
