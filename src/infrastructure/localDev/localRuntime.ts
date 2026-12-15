import {
  redactLocalSecrets,
  validateLocalEnvironment,
  type LocalEnvInput,
} from './localEnv';

export type ManagedServiceName = 'worker' | 'web';

export type StatusReasonCode =
  | 'FULL_STACK_HEALTHY'
  | 'HEALTHY_WORKER_SKIPPED'
  | 'DOCKER_UNAVAILABLE'
  | 'DATABASE_UNAVAILABLE'
  | 'SUPABASE_UNAVAILABLE'
  | 'WORKER_UNAVAILABLE'
  | 'WEB_UNAVAILABLE'
  | 'PARTIALLY_RUNNING'
  | 'STOPPED';

export interface LocalSessionState {
  readonly skipWorker: boolean;
  readonly workerMode: 'host' | 'docker' | 'skipped';
  readonly updatedAt: string;
}

export interface ReadyProbeResult {
  readonly ok: boolean;
  readonly status?: number;
  readonly reason?: string;
  readonly body?: Record<string, unknown>;
}

export interface ManagedProcessSpec {
  readonly name: ManagedServiceName;
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly env: Record<string, string | undefined>;
}

export interface LocalRuntimeDeps {
  readonly env: LocalEnvInput;
  readonly checkDockerAvailable: () => Promise<{ ok: boolean; serverVersion?: string; reason?: string }>;
  readonly composeUpInfra: () => Promise<void>;
  readonly composeStop: (removeVolumes: boolean) => Promise<void>;
  readonly composeStartWorker: () => Promise<void>;
  readonly composeStopWorker?: () => Promise<void>;
  readonly isDockerInfraRunning?: () => boolean;
  readonly isDockerWorkerRunning?: () => boolean;
  readonly isPortInUse: (port: number) => Promise<boolean>;
  readonly waitForDatabaseReady: () => Promise<{ ok: boolean; reason?: string }>;
  readonly waitForSupabaseGatewayReady: () => Promise<{ ok: boolean; reason?: string }>;
  readonly runMigrations: () => Promise<void>;
  readonly seedBaselineIfEmpty: () => Promise<{ seeded: boolean }>;
  readonly reloadPostgrestSchema?: () => Promise<void>;
  readonly readSessionState?: () => LocalSessionState | null;
  readonly writeSessionState?: (state: LocalSessionState) => void;
  readonly clearSessionState?: () => void;
  readonly preparePythonVenv: () => Promise<{ pythonBin: string; hasHostPoppler: boolean }>;
  readonly spawnManagedProcess: (spec: ManagedProcessSpec) => Promise<{ pid: number }>;
  readonly readManagedPid: (name: ManagedServiceName) => number | null;
  readonly writeManagedPid: (name: ManagedServiceName, pid: number) => void;
  readonly removeManagedPid: (name: ManagedServiceName) => void;
  readonly isPidAlive: (pid: number) => boolean;
  readonly signalPid: (pid: number, signal: 'SIGTERM' | 'SIGKILL') => boolean;
  readonly probeHttpReady: (service: ManagedServiceName) => Promise<ReadyProbeResult>;
  readonly readLogsTail: (service: ManagedServiceName, lines?: number) => string;
}

export interface DevUpOptions {
  readonly skipWorker?: boolean;
  readonly workerRuntime?: 'auto' | 'host' | 'docker';
  readonly waitForReady?: (fn: () => Promise<ReadyProbeResult>) => Promise<ReadyProbeResult>;
}

export interface DevUpResult {
  readonly status: 'RUNNING';
  readonly startedProcesses: ManagedServiceName[];
  readonly reusedProcesses: ManagedServiceName[];
  readonly reusedContainers: string[];
  readonly workerMode: 'host' | 'docker' | 'skipped';
  readonly seededBaseline: boolean;
  readonly urls: {
    readonly web: string;
    readonly ready: string;
    readonly supabaseGateway: string;
    readonly workerHealth: string | null;
  };
}

export interface DevStatusResult {
  readonly overall: 'HEALTHY' | 'DEGRADED' | 'STOPPED';
  readonly reasonCode: StatusReasonCode;
  readonly services: {
    readonly docker: boolean;
    readonly postgres: boolean;
    readonly supabaseGateway: boolean;
    readonly worker: {
      readonly running: boolean;
      readonly ready: boolean;
      readonly skipped: boolean;
      readonly mode: 'host' | 'docker' | 'skipped' | 'unknown';
      readonly pid: number | null;
    };
    readonly web: { readonly running: boolean; readonly ready: boolean; readonly pid: number | null };
  };
}

export interface DevDownResult {
  readonly stoppedProcesses: ManagedServiceName[];
  readonly composeStopped: boolean;
}

export interface DevResetOptions {
  readonly confirmed?: boolean;
  readonly skipWorker?: boolean;
}

export interface DevResetResult {
  readonly status: 'RESET_COMPLETE';
  readonly seededBaseline: boolean;
}

function getLiveManagedPid(deps: LocalRuntimeDeps, name: ManagedServiceName): number | null {
  const pid = deps.readManagedPid(name);
  if (pid === null) return null;
  if (deps.isPidAlive(pid)) {
    return pid;
  }
  deps.removeManagedPid(name);
  return null;
}

async function stopPidGracefully(
  deps: LocalRuntimeDeps,
  name: ManagedServiceName,
  pid: number
): Promise<void> {
  deps.signalPid(pid, 'SIGTERM');
  for (let i = 0; i < 10; i++) {
    if (!deps.isPidAlive(pid)) break;
    await new Promise((r) => setTimeout(r, 200));
  }
  if (deps.isPidAlive(pid)) {
    deps.signalPid(pid, 'SIGKILL');
  }
  deps.removeManagedPid(name);
}

async function waitForProbe(
  fn: () => Promise<ReadyProbeResult>,
  attempts = 20,
  delayMs = 250
): Promise<ReadyProbeResult> {
  let last: ReadyProbeResult = { ok: false, reason: 'Probe did not execute.' };
  for (let i = 0; i < attempts; i++) {
    last = await fn();
    if (last.ok) return last;
    await new Promise((r) => setTimeout(r, delayMs));
  }
  return last;
}

function failSafely(message: string, env: LocalEnvInput): never {
  throw new Error(redactLocalSecrets(message, env));
}

export async function runDevUp(
  deps: LocalRuntimeDeps,
  options: DevUpOptions = {}
): Promise<DevUpResult> {
  const skipWorker = Boolean(options.skipWorker);
  const validation = validateLocalEnvironment(deps.env, { requireWorkerVars: !skipWorker });
  if (!validation.valid) {
    failSafely(
      `Local environment validation failed:\n- ${validation.errors.join('\n- ')}`,
      deps.env
    );
  }

  const dockerStatus = await deps.checkDockerAvailable();
  if (!dockerStatus.ok) {
    failSafely(
      dockerStatus.reason ||
        'Docker daemon is not reachable. Start Docker Desktop before running npm run dev:up.',
      deps.env
    );
  }

  const existingWorkerPid = getLiveManagedPid(deps, 'worker');
  const existingWebPid = getLiveManagedPid(deps, 'web');
  const dockerInfraRunning = deps.isDockerInfraRunning?.() ?? false;
  const dockerWorkerRunning = deps.isDockerWorkerRunning?.() ?? false;

  // Guard against unowned port conflicts before starting or modifying containers/processes.
  if (!dockerInfraRunning) {
    if (await deps.isPortInUse(validation.ports.postgres)) {
      failSafely(
        `Port conflict on ${validation.ports.postgres} (PostgreSQL). Stop the conflicting process or change LOCAL_PG_PORT.`,
        deps.env
      );
    }
    if (await deps.isPortInUse(validation.ports.supabaseGateway)) {
      failSafely(
        `Port conflict on ${validation.ports.supabaseGateway} (Supabase HTTP gateway). Stop the conflicting process or change LOCAL_SUPABASE_PORT.`,
        deps.env
      );
    }
  }
  if (existingWebPid === null && (await deps.isPortInUse(validation.ports.web))) {
    failSafely(
      `Port conflict on ${validation.ports.web} (Next.js web). Stop the process using port ${validation.ports.web} or change LOCAL_WEB_PORT.`,
      deps.env
    );
  }
  if (
    !skipWorker &&
    existingWorkerPid === null &&
    !dockerWorkerRunning &&
    (await deps.isPortInUse(validation.ports.worker))
  ) {
    failSafely(
      `Port conflict on ${validation.ports.worker} (ingestion worker). Stop the conflicting process or change INGESTION_HEALTH_PORT.`,
      deps.env
    );
  }

  await deps.composeUpInfra();

  const dbReady = await deps.waitForDatabaseReady();
  if (!dbReady.ok) {
    failSafely(
      dbReady.reason ||
        `PostgreSQL did not become ready on 127.0.0.1:${validation.ports.postgres}.`,
      deps.env
    );
  }

  const gwReady = await deps.waitForSupabaseGatewayReady();
  if (!gwReady.ok) {
    failSafely(
      gwReady.reason ||
        `Local Supabase gateway did not become ready on 127.0.0.1:${validation.ports.supabaseGateway}.`,
      deps.env
    );
  }

  try {
    await deps.runMigrations();
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    failSafely(`Database migration failed: ${msg}`, deps.env);
  }

  const seedResult = await deps.seedBaselineIfEmpty();
  if (deps.reloadPostgrestSchema) {
    await deps.reloadPostgrestSchema();
  }

  const startedProcesses: ManagedServiceName[] = [];
  const reusedProcesses: ManagedServiceName[] = [];
  const reusedContainers: string[] = [];
  const newlySpawned: Array<{ name: ManagedServiceName; pid: number }> = [];
  let newlyStartedDockerWorker = false;
  const poll = options.waitForReady ?? waitForProbe;

  async function rollbackNewlyStarted(): Promise<void> {
    for (const item of [...newlySpawned].reverse()) {
      await stopPidGracefully(deps, item.name, item.pid);
    }
    if (newlyStartedDockerWorker && deps.composeStopWorker) {
      await deps.composeStopWorker().catch(() => {});
    }
  }

  let workerMode: 'host' | 'docker' | 'skipped' = 'skipped';
  if (!skipWorker) {
    const venvInfo = await deps.preparePythonVenv();
    const requestedRuntime =
      options.workerRuntime ||
      ((deps.env.LOCAL_WORKER_RUNTIME as 'auto' | 'host' | 'docker' | undefined) ?? 'auto');

    const useHostWorker =
      requestedRuntime === 'host' || (requestedRuntime === 'auto' && venvInfo.hasHostPoppler);

    if (useHostWorker && dockerWorkerRunning) {
      failSafely(
        `Port ${validation.ports.worker} mode conflict: worker-docker container is currently running. Stop it via 'npm run dev:down' before starting host worker mode.`,
        deps.env
      );
    }
    if (!useHostWorker && existingWorkerPid !== null) {
      failSafely(
        `Port ${validation.ports.worker} mode conflict: host worker process (PID ${existingWorkerPid}) is currently running. Stop it via 'npm run dev:down' before starting docker worker mode.`,
        deps.env
      );
    }
    if (requestedRuntime === 'host' && !venvInfo.hasHostPoppler) {
      failSafely(
        'LOCAL_WORKER_RUNTIME=host requires poppler-utils (pdftoppm/pdfinfo) on PATH. Install poppler-utils or use auto/docker mode.',
        deps.env
      );
    }

    if (useHostWorker && existingWorkerPid !== null) {
      const workerProbe = await poll(() => deps.probeHttpReady('worker'), 3, 100);
      if (workerProbe.ok) {
        reusedProcesses.push('worker');
        workerMode = 'host';
      } else {
        await stopPidGracefully(deps, 'worker', existingWorkerPid);
      }
    }

    if (!useHostWorker && dockerWorkerRunning) {
      const dockerProbe = await poll(() => deps.probeHttpReady('worker'), 3, 100);
      if (dockerProbe.ok) {
        reusedContainers.push('ingestion-worker');
        workerMode = 'docker';
      } else if (deps.composeStopWorker) {
        await deps.composeStopWorker();
      }
    }

    if (!reusedProcesses.includes('worker') && !reusedContainers.includes('ingestion-worker')) {
      if (useHostWorker) {
        workerMode = 'host';
        const spawned = await deps.spawnManagedProcess({
          name: 'worker',
          command: venvInfo.pythonBin,
          args: ['-m', 'worker'],
          cwd: 'ingestion',
          env: {
            DATABASE_URL: deps.env.DATABASE_URL,
            SUPABASE_URL: deps.env.NEXT_PUBLIC_SUPABASE_URL,
            SUPABASE_SERVICE_ROLE_KEY: deps.env.SUPABASE_SERVICE_ROLE_KEY,
            GEMINI_API_KEY: deps.env.GEMINI_API_KEY,
            GEMINI_MODEL: deps.env.GEMINI_MODEL || 'gemini-3.8-flash',
            INGESTION_HEALTH_PORT: String(validation.ports.worker),
          },
        });
        deps.writeManagedPid('worker', spawned.pid);
        newlySpawned.push({ name: 'worker', pid: spawned.pid });
        startedProcesses.push('worker');
      } else {
        workerMode = 'docker';
        await deps.composeStartWorker();
        newlyStartedDockerWorker = true;
      }

      const workerProbe = await poll(() => deps.probeHttpReady('worker'));
      if (!workerProbe.ok) {
        const tail = deps.readLogsTail('worker', 25);
        await rollbackNewlyStarted();
        failSafely(
          `Python ingestion worker failed readiness check: ${workerProbe.reason || `HTTP ${workerProbe.status}`}${tail ? `\n${tail}` : ''}`,
          deps.env
        );
      }
    }
  }

  if (existingWebPid !== null) {
    const webProbe = await poll(() => deps.probeHttpReady('web'), 3, 100);
    if (webProbe.ok) {
      reusedProcesses.push('web');
    } else {
      await stopPidGracefully(deps, 'web', existingWebPid);
    }
  }

  if (!reusedProcesses.includes('web')) {
    const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
    const spawnedWeb = await deps.spawnManagedProcess({
      name: 'web',
      command: npmCmd,
      args: ['run', 'dev', '--', '--port', String(validation.ports.web), '--hostname', '127.0.0.1'],
      cwd: '.',
      env: { ...deps.env } as Record<string, string | undefined>,
    });
    deps.writeManagedPid('web', spawnedWeb.pid);
    newlySpawned.push({ name: 'web', pid: spawnedWeb.pid });
    startedProcesses.push('web');

    const webProbe = await poll(() => deps.probeHttpReady('web'));
    if (!webProbe.ok) {
      const tail = deps.readLogsTail('web', 25);
      await rollbackNewlyStarted();
      failSafely(
        `Next.js application failed /api/ready probe: ${webProbe.reason || `HTTP ${webProbe.status}`}${tail ? `\n${tail}` : ''}`,
        deps.env
      );
    }
  }

  deps.writeSessionState?.({
    skipWorker,
    workerMode,
    updatedAt: new Date().toISOString(),
  });

  return {
    status: 'RUNNING',
    startedProcesses,
    reusedProcesses,
    reusedContainers,
    workerMode,
    seededBaseline: seedResult.seeded,
    urls: {
      web: `http://127.0.0.1:${validation.ports.web}`,
      ready: `http://127.0.0.1:${validation.ports.web}/api/ready`,
      supabaseGateway: `http://127.0.0.1:${validation.ports.supabaseGateway}`,
      workerHealth: skipWorker ? null : `http://127.0.0.1:${validation.ports.worker}/ready`,
    },
  };
}

export async function runDevStatus(deps: LocalRuntimeDeps): Promise<DevStatusResult> {
  const docker = (await deps.checkDockerAvailable()).ok;
  const session = deps.readSessionState?.() ?? null;
  const postgres = docker ? (await deps.waitForDatabaseReady()).ok : false;
  const supabaseGateway = docker ? (await deps.waitForSupabaseGatewayReady()).ok : false;

  const workerPid = getLiveManagedPid(deps, 'worker');
  const dockerWorkerRunning = docker ? (deps.isDockerWorkerRunning?.() ?? false) : false;
  const workerProbe = await deps.probeHttpReady('worker').catch(() => ({ ok: false }));
  const workerRunning = workerPid !== null || dockerWorkerRunning || workerProbe.ok;
  const workerSkipped = Boolean(session?.skipWorker) && !workerRunning;

  const webPid = getLiveManagedPid(deps, 'web');
  const webProbe = await deps.probeHttpReady('web').catch(() => ({ ok: false }));
  const webRunning = webPid !== null || webProbe.ok;

  const detectedWorkerMode: 'host' | 'docker' | 'skipped' | 'unknown' = workerSkipped
    ? 'skipped'
    : dockerWorkerRunning
      ? 'docker'
      : workerPid !== null
        ? 'host'
        : session?.workerMode ?? 'unknown';

  let overall: 'HEALTHY' | 'DEGRADED' | 'STOPPED' = 'STOPPED';
  let reasonCode: StatusReasonCode = 'STOPPED';

  if (!docker) {
    overall = 'STOPPED';
    reasonCode = 'DOCKER_UNAVAILABLE';
  } else if (!postgres && !supabaseGateway && !webRunning && !workerRunning) {
    overall = 'STOPPED';
    reasonCode = 'DATABASE_UNAVAILABLE';
  } else if (!postgres) {
    overall = 'DEGRADED';
    reasonCode = 'DATABASE_UNAVAILABLE';
  } else if (!supabaseGateway) {
    overall = 'DEGRADED';
    reasonCode = 'SUPABASE_UNAVAILABLE';
  } else if (!webProbe.ok) {
    overall = 'DEGRADED';
    reasonCode = webRunning || workerRunning ? 'WEB_UNAVAILABLE' : 'PARTIALLY_RUNNING';
  } else if (workerSkipped) {
    overall = 'HEALTHY';
    reasonCode = 'HEALTHY_WORKER_SKIPPED';
  } else if (!workerProbe.ok) {
    overall = 'DEGRADED';
    reasonCode = 'WORKER_UNAVAILABLE';
  } else {
    overall = 'HEALTHY';
    reasonCode = 'FULL_STACK_HEALTHY';
  }

  return {
    overall,
    reasonCode,
    services: {
      docker,
      postgres,
      supabaseGateway,
      worker: {
        running: workerRunning,
        ready: workerProbe.ok,
        skipped: workerSkipped,
        mode: detectedWorkerMode,
        pid: workerPid,
      },
      web: { running: webRunning, ready: webProbe.ok, pid: webPid },
    },
  };
}

export async function runDevDown(deps: LocalRuntimeDeps): Promise<DevDownResult> {
  const stoppedProcesses: ManagedServiceName[] = [];
  for (const name of ['web', 'worker'] as const) {
    const pid = getLiveManagedPid(deps, name);
    if (pid !== null) {
      await stopPidGracefully(deps, name, pid);
      stoppedProcesses.push(name);
    } else {
      deps.removeManagedPid(name);
    }
  }
  await deps.composeStop(false);
  deps.clearSessionState?.();
  return {
    stoppedProcesses,
    composeStopped: true,
  };
}

export async function runDevReset(
  deps: LocalRuntimeDeps,
  options: DevResetOptions = {}
): Promise<DevResetResult> {
  if (!options.confirmed) {
    throw new Error(
      'Refusing destructive local database reset without explicit confirmation (pass --yes).'
    );
  }
  const validation = validateLocalEnvironment(deps.env, {
    requireWorkerVars: !options.skipWorker,
  });
  if (!validation.valid) {
    failSafely(
      `Refusing reset because local environment validation failed:\n- ${validation.errors.join('\n- ')}`,
      deps.env
    );
  }

  await runDevDown(deps);
  await deps.composeStop(true);
  await deps.composeUpInfra();

  const dbReady = await deps.waitForDatabaseReady();
  if (!dbReady.ok) {
    failSafely(dbReady.reason || 'PostgreSQL failed to restart after reset.', deps.env);
  }
  const gwReady = await deps.waitForSupabaseGatewayReady();
  if (!gwReady.ok) {
    failSafely(gwReady.reason || 'Supabase gateway failed to restart after reset.', deps.env);
  }

  await deps.runMigrations();
  const seed = await deps.seedBaselineIfEmpty();
  if (deps.reloadPostgrestSchema) {
    await deps.reloadPostgrestSchema();
  }
  return {
    status: 'RESET_COMPLETE',
    seededBaseline: seed.seeded,
  };
}
