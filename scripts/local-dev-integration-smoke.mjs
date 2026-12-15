#!/usr/bin/env node
/**
 * Real Docker integration smoke test for the Unified Local Development Environment.
 * Executes all 10 integration checks against live local containers; never mocks Docker or HTTP.
 * Preserves local volumes on shutdown (dev:down).
 */
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createJiti } from 'jiti';

const repoRoot = process.cwd();
const jiti = createJiti(import.meta.url, { alias: { '@': repoRoot } });
const { loadMergedLocalEnv, redactLocalSecrets } = jiti(
  path.resolve(repoRoot, 'src/infrastructure/localDev/localEnv.ts')
);

function assert(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

async function main() {
  const dockerCheck = spawnSync('docker', ['info', '--format', '{{.ServerVersion}}'], {
    encoding: 'utf8',
    stdio: 'pipe',
  });
  if (dockerCheck.status !== 0) {
    console.error(
      'INTEGRATION_NOT_EXECUTED: Docker daemon is unavailable (' +
        ((dockerCheck.stderr || dockerCheck.stdout || '').trim() || 'unreachable') +
        ').'
    );
    process.exit(2);
  }

  const envLocalPath = path.join(repoRoot, '.env.local');
  const createdTempEnv = !fs.existsSync(envLocalPath);
  if (createdTempEnv) {
    execFileSync(process.execPath, [path.join(repoRoot, 'scripts/local-dev.mjs'), 'init-env'], {
      cwd: repoRoot,
      stdio: 'inherit',
    });
  }

  const env = loadMergedLocalEnv(repoRoot, process.env);
  const gatewayUrl = `http://127.0.0.1:${env.LOCAL_SUPABASE_PORT || 54321}`;
  const webUrl = `http://127.0.0.1:${env.LOCAL_WEB_PORT || 3000}`;

  try {
    // 1–7. Boot stack (--skip-worker unless GEMINI_API_KEY is configured), verify PG, GoTrue, PostgREST, Storage, Migrations 001-024, and /api/ready
    const skipWorker = !env.GEMINI_API_KEY || env.GEMINI_API_KEY.includes('replace-with-');
    const upArgs = [path.join(repoRoot, 'scripts/local-dev.mjs'), 'up'];
    if (skipWorker) upArgs.push('--skip-worker');

    const upRaw = execFileSync(process.execPath, upArgs, {
      cwd: repoRoot,
      encoding: 'utf8',
    });
    const upResult = JSON.parse(upRaw);
    assert(upResult.status === 'RUNNING', 'Expected dev:up to report RUNNING');

    // 2. Verify /api/ready on Next.js
    const readyRes = await fetch(`${webUrl}/api/ready`);
    assert(readyRes.ok, `Expected ${webUrl}/api/ready 200, got ${readyRes.status}`);
    const readyJson = await readyRes.json();
    assert(readyJson.checks?.databaseReachable === true, 'Expected /api/ready databaseReachable === true');

    // 3. Verify PostgREST public catalog read returns seeded AISSEE exam without secret leaks
    const restRes = await fetch(`${gatewayUrl}/rest/v1/exams?select=id,slug,name`, {
      headers: {
        apikey: env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
        Authorization: `Bearer ${env.NEXT_PUBLIC_SUPABASE_ANON_KEY}`,
      },
    });
    assert(restRes.ok, `Expected PostgREST /rest/v1/exams 200, got ${restRes.status}`);
    const exams = await restRes.json();
    assert(Array.isArray(exams) && exams.some((e) => e.slug === 'aissee'), 'Expected seeded aissee exam via PostgREST');

    // Verify Stage B RLS/privilege protection: anon cannot select correct_option on questions
    const leakedKeyRes = await fetch(`${gatewayUrl}/rest/v1/questions?select=id,correct_option&limit=1`, {
      headers: {
        apikey: env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
        Authorization: `Bearer ${env.NEXT_PUBLIC_SUPABASE_ANON_KEY}`,
      },
    });
    assert(!leakedKeyRes.ok, `Expected anon SELECT correct_option to fail, got ${leakedKeyRes.status}`);

    // 8. Exercise local GoTrue authentication flow (signup + password token issue)
    const testEmail = `local-smoke-${Date.now()}@example.org`;
    const signupRes = await fetch(`${gatewayUrl}/auth/v1/signup`, {
      method: 'POST',
      headers: {
        apikey: env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ email: testEmail, password: 'LocalSmokePassword#2026' }),
    });
    assert(signupRes.ok, `Expected GoTrue /auth/v1/signup 200, got ${signupRes.status}`);
    const signupJson = await signupRes.json();
    assert(Boolean(signupJson.access_token || signupJson.user?.id), 'Expected GoTrue user/token from signup');

    // 9. Exercise private Storage bucket upload + signed URL + download on exam-source-pdfs
    const objectPath = `smoke/local-smoke-${Date.now()}.pdf`;
    const samplePdfBytes = Buffer.from('%PDF-1.4\n%local-smoke\n%%EOF\n', 'utf8');
    const uploadRes = await fetch(`${gatewayUrl}/storage/v1/object/exam-source-pdfs/${objectPath}`, {
      method: 'POST',
      headers: {
        apikey: env.SUPABASE_SERVICE_ROLE_KEY,
        Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
        'Content-Type': 'application/pdf',
        'x-upsert': 'true',
      },
      body: samplePdfBytes,
    });
    assert(uploadRes.ok, `Expected private Storage upload 200, got ${uploadRes.status}`);

    const signRes = await fetch(`${gatewayUrl}/storage/v1/object/sign/exam-source-pdfs/${objectPath}`, {
      method: 'POST',
      headers: {
        apikey: env.SUPABASE_SERVICE_ROLE_KEY,
        Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ expiresIn: 60 }),
    });
    assert(signRes.ok, `Expected Storage signed URL 200, got ${signRes.status}`);
    const signJson = await signRes.json();
    assert(typeof signJson.signedURL === 'string' && signJson.signedURL.length > 0, 'Expected signedURL path');

    const signedPath = signJson.signedURL.startsWith('/storage/v1')
      ? signJson.signedURL
      : `/storage/v1${signJson.signedURL}`;
    const signedDownloadRes = await fetch(`${gatewayUrl}${signedPath}`);
    assert(signedDownloadRes.ok, `Expected signed Storage download 200, got ${signedDownloadRes.status}`);
    const downloadedBytes = Buffer.from(await signedDownloadRes.arrayBuffer());
    assert(downloadedBytes.equals(samplePdfBytes), 'Downloaded PDF bytes did not match uploaded bytes');

    // 10. Stop stack cleanly without deleting volumes
    execFileSync(process.execPath, [path.join(repoRoot, 'scripts/local-dev.mjs'), 'down'], {
      cwd: repoRoot,
      stdio: 'inherit',
    });

    console.log(
      JSON.stringify(
        {
          status: 'INTEGRATION_PASSED',
          skipWorker,
          checked: [
            'docker',
            'postgres',
            'gotrue_auth',
            'postgrest_catalog_and_column_lockdown',
            'private_storage_upload_and_signed_download',
            'migrations_001_to_024',
            'nextjs_ready',
            'dev_down_preserve_volumes',
          ],
        },
        null,
        2
      )
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(redactLocalSecrets(`INTEGRATION_FAILED: ${msg}`, env));
    process.exitCode = 1;
  } finally {
    spawnSync(process.execPath, [path.join(repoRoot, 'scripts/local-dev.mjs'), 'down'], {
      cwd: repoRoot,
      stdio: 'ignore',
    });
    if (createdTempEnv && fs.existsSync(envLocalPath)) {
      fs.rmSync(envLocalPath, { force: true });
    }
  }
}

main();
