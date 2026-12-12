import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('server-only', () => ({}));
import {
  createPrivilegedServiceRoleClient,
  createPublicServerSupabaseClient,
  createUserScopedSupabaseClient,
} from '@/lib/supabaseServer';
import { isProvisionalGuardianOnboardingEnabled } from '@/lib/guardianAuthServer';
import { isProvisionalOnboardingEnabled } from '@/src/application/services/provisionalOnboardingFlag';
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

function resolveImportTarget(fromFile: string, specifier: string): string | null {
  let base: string | null = null;
  if (specifier.startsWith('@/')) {
    base = path.join(ROOT_DIR, specifier.slice(2));
  } else if (specifier.startsWith('.')) {
    base = path.resolve(path.dirname(fromFile), specifier);
  }
  if (!base) return null;

  const candidates = [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    `${base}.js`,
    `${base}.jsx`,
    path.join(base, 'index.ts'),
    path.join(base, 'index.tsx'),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      return path.normalize(candidate);
    }
  }
  return null;
}

function extractModuleSpecifiers(filePath: string): string[] {
  const sourceText = fs.readFileSync(filePath, 'utf8');
  const sourceFile = ts.createSourceFile(filePath, sourceText, ts.ScriptTarget.Latest, true);
  const specifiers: string[] = [];

  function visit(node: ts.Node) {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      if (node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
        specifiers.push(node.moduleSpecifier.text);
      }
    } else if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments.length > 0 &&
      ts.isStringLiteral(node.arguments[0])
    ) {
      specifiers.push(node.arguments[0].text);
    }
    ts.forEachChild(node, visit);
  }

  visit(sourceFile);
  return specifiers;
}

function collectClientDependencyGraph(entrypoints: string[]): string[] {
  const visited = new Set<string>();
  const queue = entrypoints.map((f) => path.normalize(f));

  while (queue.length > 0) {
    const current = queue.shift()!;
    if (visited.has(current) || !fs.existsSync(current)) continue;
    visited.add(current);

    for (const specifier of extractModuleSpecifiers(current)) {
      const target = resolveImportTarget(current, specifier);
      if (target && !visited.has(target)) {
        queue.push(target);
      }
    }
  }

  return Array.from(visited);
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

  it('requires explicit authorization context and actorId for user/admin privileged access', () => {
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'server-secret-service-role-key';

    expect(() =>
      createPrivilegedServiceRoleClient({
        authorizedBy: 'authenticated_owner',
        reason: '   ',
        actorId: 'user-1',
      })
    ).toThrow(/reason/i);

    expect(() =>
      createPrivilegedServiceRoleClient({
        authorizedBy: 'authenticated_owner',
        reason: 'Evaluate attempt',
        actorId: '',
      })
    ).toThrow(/actorId/i);

    expect(() =>
      createPrivilegedServiceRoleClient({
        authorizedBy: 'rbac_admin',
        reason: 'Publish paper',
      })
    ).toThrow(/actorId/i);

    const ownerClient = createPrivilegedServiceRoleClient({
      authorizedBy: 'authenticated_owner',
      reason: 'Server evaluation of verified user attempt',
      actorId: 'user-1',
    });
    expect(ownerClient).toBeDefined();

    const workerClient = createPrivilegedServiceRoleClient({
      authorizedBy: 'system_worker',
      reason: 'Scheduled expiry auto-submission',
    });
    expect(workerClient).toBeDefined();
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

  it('uses canonical EXAM_PORTAL_ALLOW_PROVISIONAL_ONBOARDING consistently across guardian and student auth', () => {
    delete process.env.EXAM_PORTAL_ALLOW_PROVISIONAL_ONBOARDING;
    process.env.ENABLE_PROVISIONAL_GUARDIAN_ONBOARDING = 'true';
    expect(isProvisionalOnboardingEnabled()).toBe(false);
    expect(isProvisionalGuardianOnboardingEnabled()).toBe(false);

    process.env.EXAM_PORTAL_ALLOW_PROVISIONAL_ONBOARDING = 'false';
    expect(isProvisionalOnboardingEnabled()).toBe(false);
    expect(isProvisionalGuardianOnboardingEnabled()).toBe(false);

    process.env.EXAM_PORTAL_ALLOW_PROVISIONAL_ONBOARDING = 'true';
    expect(isProvisionalOnboardingEnabled()).toBe(true);
    expect(isProvisionalGuardianOnboardingEnabled()).toBe(true);
  });
});

describe('Module dependency graph and RSC boundary verification', () => {
  it('enforces server-only marker, explicit queries, and RSC leak assertion', () => {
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
    expect(examServiceSrc).toContain('assertNoAnswerKeyLeak');

    const testPageSrc = fs.readFileSync(
      path.join(ROOT_DIR, 'app/test/[paperId]/page.tsx'),
      'utf8'
    );
    expect(testPageSrc).toContain('assertNoAnswerKeyLeak');

    const testClientSrc = fs.readFileSync(
      path.join(ROOT_DIR, 'components/exam/TestExamClient.tsx'),
      'utf8'
    );
    expect(testClientSrc).toContain('startAttemptSession');
    expect(testClientSrc).toContain('syncAttemptSession');
    expect(testClientSrc).toContain('executeManualSubmitFlow');
    expect(testClientSrc).toContain('executeExpirySubmitFlow');
    expect(testClientSrc).not.toContain('localResultSummary');
    expect(testClientSrc).not.toContain('correct_option');
    expect(testClientSrc).not.toContain('startedAt');
    expect(testClientSrc).not.toContain('completedAt');

    const cbtClientSrc = fs.readFileSync(
      path.join(ROOT_DIR, 'lib/cbtAttemptClient.ts'),
      'utf8'
    );
    expect(cbtClientSrc).toContain('parseEvaluatedAttemptReview');
    expect(cbtClientSrc).toContain('submitAttemptSession');

    const serverFilesToGuard = [
      'lib/authServer.ts',
      'lib/adminAuthServer.ts',
      'lib/adminHttpError.ts',
      'lib/guardianAuthServer.ts',
      'lib/studentAuthServer.ts',
      'lib/submissionHttpError.ts',
      'src/infrastructure/supabase/attemptSubmissionRepository.ts',
      'src/infrastructure/supabase/adminRepository.ts',
      'src/infrastructure/supabase/studentAuthRepository.ts',
      'src/infrastructure/supabase/studentDashboardRepository.ts',
      'src/infrastructure/supabase/studentResultsRepository.ts',
      'src/infrastructure/supabase/studentBookmarksRepository.ts',
      'src/infrastructure/auth/pinHasher.ts',
      'src/infrastructure/auth/sessionTokens.ts',
    ];
    for (const relPath of serverFilesToGuard) {
      const src = fs.readFileSync(path.join(ROOT_DIR, relPath), 'utf8');
      expect(src, `${relPath} must declare server-only`).toMatch(/import\s+['"]server-only['"]/);
    }

    const serverRouteAndRepoFiles = [
      ...collectSourceFiles(path.join(ROOT_DIR, 'app/api')),
      ...collectSourceFiles(path.join(ROOT_DIR, 'src/infrastructure')),
    ];
    for (const filePath of serverRouteAndRepoFiles) {
      const src = fs.readFileSync(filePath, 'utf8');
      expect(src, `${filePath} must not use legacy browser supabaseClient`).not.toContain(
        'lib/supabaseClient'
      );
      expect(src, `${filePath} must not call .select('*')`).not.toMatch(
        /\.select\(\s*['"]\*['"]\s*\)/
      );
    }
  });

  it('verifies transitive TypeScript dependency graph from client modules reaches zero server/secret modules', () => {
    const clientEntrypoints = [
      ...collectSourceFiles(path.join(ROOT_DIR, 'components')),
      ...collectSourceFiles(path.join(ROOT_DIR, 'hooks')),
      ...collectSourceFiles(path.join(ROOT_DIR, 'app')).filter((file) => {
        if (file.includes(`${path.sep}api${path.sep}`)) return false;
        return /^['"]use client['"]/m.test(fs.readFileSync(file, 'utf8'));
      }),
    ];

    const reachableFiles = collectClientDependencyGraph(clientEntrypoints);
    expect(reachableFiles.length).toBeGreaterThan(0);

    const forbiddenTargets = [
      path.normalize(path.join(ROOT_DIR, 'lib/supabaseServer.ts')),
      path.normalize(path.join(ROOT_DIR, 'lib/authServer.ts')),
      path.normalize(path.join(ROOT_DIR, 'lib/adminAuthServer.ts')),
      path.normalize(path.join(ROOT_DIR, 'lib/adminHttpError.ts')),
      path.normalize(path.join(ROOT_DIR, 'lib/guardianAuthServer.ts')),
      path.normalize(path.join(ROOT_DIR, 'lib/studentAuthServer.ts')),
      path.normalize(path.join(ROOT_DIR, 'lib/examService.ts')),
      path.normalize(path.join(ROOT_DIR, 'lib/mockData.ts')),
      path.normalize(path.join(ROOT_DIR, 'src/infrastructure/auth/pinHasher.ts')),
      path.normalize(path.join(ROOT_DIR, 'src/infrastructure/auth/sessionTokens.ts')),
      path.normalize(path.join(ROOT_DIR, 'src/infrastructure/supabase/adminRepository.ts')),
      path.normalize(path.join(ROOT_DIR, 'src/infrastructure/supabase/studentAuthRepository.ts')),
      path.normalize(path.join(ROOT_DIR, 'src/infrastructure/supabase/studentDashboardRepository.ts')),
      path.normalize(path.join(ROOT_DIR, 'src/infrastructure/supabase/studentResultsRepository.ts')),
      path.normalize(path.join(ROOT_DIR, 'src/infrastructure/supabase/studentBookmarksRepository.ts')),
    ];

    for (const filePath of reachableFiles) {
      for (const forbidden of forbiddenTargets) {
        expect(filePath, `Client dependency graph must not reach ${forbidden}`).not.toBe(
          forbidden
        );
      }
      expect(filePath).not.toContain(`${path.sep}app${path.sep}api${path.sep}`);

      const content = fs.readFileSync(filePath, 'utf8');
      expect(content, `${filePath} must not reference SUPABASE_SERVICE_ROLE_KEY`).not.toContain(
        'SUPABASE_SERVICE_ROLE_KEY'
      );
      expect(content, `${filePath} must not reference correct_option`).not.toContain(
        'correct_option'
      );
      expect(content, `${filePath} must not embed mock answer explanations`).not.toContain(
        mockQuestions[0].explanation as string
      );
    }
  });
});
