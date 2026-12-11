import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('server-only', () => ({}));
import {
  createPrivilegedServiceRoleClient,
  createPublicServerSupabaseClient,
  createUserScopedSupabaseClient,
} from '@/lib/supabaseServer';
import { mockQuestions } from '@/lib/mockData';

const ROOT_DIR = process.cwd();

function collectSourceFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectSourceFiles(fullPath));
    } else if (/\.(ts|tsx|js|jsx)$/.test(entry.name)) {
      files.push(fullPath);
    }
  }
  return files;
}

describe('Server Supabase security boundaries', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    process.env = {
      ...originalEnv,
      NEXT_PUBLIC_SUPABASE_URL: 'https://example-project.supabase.co',
      NEXT_PUBLIC_SUPABASE_ANON_KEY: 'public-anon-key-value',
    };
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    delete process.env.NEXT_PUBLIC_SUPABASE_SERVICE_ROLE_KEY;
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    vi.unstubAllGlobals();
  });

  it('rejects empty or missing JWT in createUserScopedSupabaseClient without falling back', () => {
    expect(() => createUserScopedSupabaseClient('')).toThrow(/access token/i);
    expect(() => createUserScopedSupabaseClient('   ')).toThrow(/access token/i);
  });

  it('creates an RLS-respecting client for valid user JWTs', () => {
    const client = createUserScopedSupabaseClient('user.jwt.token');
    expect(client).toBeDefined();
  });

  it('creates a public server client when configured and returns null when unconfigured', () => {
    expect(createPublicServerSupabaseClient()).not.toBeNull();
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://your-project.supabase.co';
    expect(createPublicServerSupabaseClient()).toBeNull();
  });

  it('rejects missing SUPABASE_SERVICE_ROLE_KEY and ignores NEXT_PUBLIC_SUPABASE_SERVICE_ROLE_KEY', () => {
    process.env.NEXT_PUBLIC_SUPABASE_SERVICE_ROLE_KEY = 'must-never-be-read';

    expect(() =>
      createPrivilegedServiceRoleClient({
        authorizedBy: 'rbac_admin',
        reason: 'Audit check',
        actorId: 'admin-1',
      })
    ).toThrow(/SUPABASE_SERVICE_ROLE_KEY/i);
  });

  it('requires explicit authorization context for privileged service_role access', () => {
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'server-secret-service-role-key';

    expect(() =>
      createPrivilegedServiceRoleClient({
        authorizedBy: 'authenticated_owner',
        reason: '   ',
        actorId: 'user-1',
      })
    ).toThrow(/reason/i);

    const client = createPrivilegedServiceRoleClient({
      authorizedBy: 'authenticated_owner',
      reason: 'Server evaluation of verified user attempt',
      actorId: 'user-1',
    });
    expect(client).toBeDefined();
  });

  it('blocks server clients if window is defined (browser execution guard)', () => {
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'server-secret-service-role-key';
    vi.stubGlobal('window', {});

    expect(() => createUserScopedSupabaseClient('user.jwt.token')).toThrow(/server/i);
    expect(() =>
      createPrivilegedServiceRoleClient({
        authorizedBy: 'system_worker',
        reason: 'Background expiry',
      })
    ).toThrow(/server/i);
    expect(() => createPublicServerSupabaseClient()).toThrow(/server/i);
  });
});

describe('Static import and client-bundle leak guards', () => {
  it('enforces server-only marker and explicit queries on server Supabase modules', () => {
    const supabaseServerSrc = fs.readFileSync(
      path.join(ROOT_DIR, 'lib/supabaseServer.ts'),
      'utf8'
    );
    expect(supabaseServerSrc).toMatch(/import\s+['"]server-only['"]/);
    expect(supabaseServerSrc).not.toContain('NEXT_PUBLIC_SUPABASE_SERVICE_ROLE_KEY');

    const examServiceSrc = fs.readFileSync(
      path.join(ROOT_DIR, 'lib/examService.ts'),
      'utf8'
    );
    expect(examServiceSrc).toMatch(/import\s+['"]server-only['"]/);
    expect(examServiceSrc).not.toMatch(/\.select\(\s*['"]\*['"]\s*\)/);
  });

  it('forbids client modules from importing server modules, raw answer fixtures, or service keys', () => {
    const candidateFiles = [
      ...collectSourceFiles(path.join(ROOT_DIR, 'components')),
      ...collectSourceFiles(path.join(ROOT_DIR, 'hooks')),
      ...collectSourceFiles(path.join(ROOT_DIR, 'app')).filter(
        (file) => !file.includes(`${path.sep}api${path.sep}`)
      ),
    ];

    for (const filePath of candidateFiles) {
      const content = fs.readFileSync(filePath, 'utf8');
      const isClientComponent =
        filePath.includes(`${path.sep}components${path.sep}`) ||
        filePath.includes(`${path.sep}hooks${path.sep}`) ||
        /^['"]use client['"]/m.test(content);

      if (!isClientComponent) continue;

      expect(content, `${filePath} must not import supabaseServer`).not.toContain(
        'supabaseServer'
      );
      expect(content, `${filePath} must not import examService`).not.toContain('examService');
      expect(content, `${filePath} must not import raw mockData`).not.toContain('lib/mockData');
      expect(content, `${filePath} must not reference SUPABASE_SERVICE_ROLE_KEY`).not.toContain(
        'SUPABASE_SERVICE_ROLE_KEY'
      );
      expect(content, `${filePath} must not use client-side correct_option`).not.toContain(
        'correct_option'
      );
      expect(content, `${filePath} must not compute localResultSummary`).not.toContain(
        'localResultSummary'
      );
      expect(content, `${filePath} must not embed mock answer explanations`).not.toContain(
        mockQuestions[0].explanation as string
      );
    }
  });
});
