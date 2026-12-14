import type { PublicExamPaperBundle } from '@/src/application/dto/exam';

export interface SyntheticStudentRecord {
  readonly index: number;
  readonly studentId: string;
  readonly guardianId: string;
  readonly username: string;
  readonly displayName: string;
  readonly targetClass: 6 | 9;
  readonly birthYear: number;
}

export interface SyntheticPaperFixture {
  readonly examId: string;
  readonly examSlug: 'aissee' | 'jnvst';
  readonly subjectId: string;
  readonly sectionId: string;
  readonly paperId: string;
  readonly targetClass: 6 | 9;
  readonly durationMinutes: number;
  readonly questions: readonly {
    readonly id: string;
    readonly questionNumber: number;
    readonly section: string;
    readonly questionText: string;
    readonly options: Readonly<Record<'A' | 'B' | 'C' | 'D', string>>;
    readonly marks: number;
    readonly negativeMarks: number;
  }[];
  readonly publicPaperBundle: PublicExamPaperBundle;
}

const SYNTHETIC_DEFAULT_PIN = '482915';

function deterministicLoadUuid(namespaceHex: string, index: number): string {
  const padded = String(index).padStart(12, '0').slice(-12);
  return `d5100000-0000-4000-${namespaceHex}-${padded}`;
}

export function getSyntheticDefaultPin(): string {
  return SYNTHETIC_DEFAULT_PIN;
}

/**
 * Generates deterministic, zero-PII synthetic students isolated inside the
 * `load_s_*` username prefix and `d5100000-0000-4000-...` UUID namespace.
 */
export function buildSyntheticStudentCohort(input: {
  readonly count: number;
  readonly runPrefix: string;
  readonly targetClass: 6 | 9;
}): readonly SyntheticStudentRecord[] {
  const count = Math.max(1, Math.min(5000, Math.floor(input.count)));
  const cleanPrefix = input.runPrefix.replace(/[^a-z0-9_]/gi, '').toLowerCase() || 'run';
  const students: SyntheticStudentRecord[] = [];

  for (let i = 1; i <= count; i++) {
    const suffix = String(i).padStart(4, '0');
    students.push({
      index: i,
      studentId: deterministicLoadUuid('8000', i),
      guardianId: deterministicLoadUuid('8100', Math.ceil(i / 2)),
      username: `load_s_${cleanPrefix}_${suffix}`,
      displayName: `Load Student ${suffix}`,
      targetClass: input.targetClass,
      birthYear: input.targetClass === 6 ? 2015 : 2012,
    });
  }

  return students;
}

/**
 * Builds an answer-key-free public AISSEE/JNVST test paper fixture with KaTeX
 * expressions and a shared comprehension passage for payload & navigation testing.
 */
export function buildSyntheticPaperFixture(input: {
  readonly examSlug?: 'aissee' | 'jnvst';
  readonly targetClass: 6 | 9;
  readonly questionCount?: number;
  readonly durationMinutes?: number;
}): SyntheticPaperFixture {
  const examSlug = input.examSlug ?? 'aissee';
  const questionCount = Math.max(5, Math.min(150, input.questionCount ?? 50));
  const durationMinutes = input.durationMinutes ?? (input.targetClass === 6 ? 150 : 180);

  const examId = deterministicLoadUuid('a000', examSlug === 'aissee' ? 1 : 2);
  const subjectId = deterministicLoadUuid('b000', input.targetClass);
  const sectionId = deterministicLoadUuid('b100', input.targetClass);
  const paperId = deterministicLoadUuid('a000', input.targetClass === 6 ? 101 : 102);
  const passageId = deterministicLoadUuid('c000', 1);

  const questions: Array<{
    readonly id: string;
    readonly questionNumber: number;
    readonly section: string;
    readonly questionText: string;
    readonly options: Readonly<Record<'A' | 'B' | 'C' | 'D', string>>;
    readonly marks: number;
    readonly negativeMarks: number;
  }> = [];

  for (let q = 1; q <= questionCount; q++) {
    const id = deterministicLoadUuid('9000', q);
    const section = q <= Math.ceil(questionCount / 2) ? 'Mathematics' : 'Intelligence';
    const marks = input.targetClass === 6 ? 3 : 4;
    questions.push({
      id,
      questionNumber: q,
      section,
      questionText: `Load Q${q}: Evaluate $\\frac{${q} + ${q * 2}}{3}$ for synthetic Class ${input.targetClass}.`,
      options: {
        A: String(q),
        B: String(q + 1),
        C: String(q + 2),
        D: String(q + 3),
      },
      marks,
      negativeMarks: 0,
    });
  }

  const totalMarks = questions.reduce((sum, item) => sum + item.marks, 0);

  const fixedCreatedAt = '2026-12-01T00:00:00.000Z';

  const publicPaperBundle: PublicExamPaperBundle = {
    exam: {
      id: examId,
      slug: examSlug,
      name: examSlug === 'aissee' ? 'AISSEE' : 'JNVST',
      target_classes: [6, 9],
      created_at: fixedCreatedAt,
    },
    paper: {
      id: paperId,
      exam_id: examId,
      title: `Synthetic Load Baseline ${examSlug.toUpperCase()} Class ${input.targetClass}`,
      year: 2025,
      target_class: input.targetClass,
      duration_minutes: durationMinutes,
      total_marks: totalMarks,
      sections: ['Mathematics', 'Intelligence'],
      is_published: true,
      created_at: fixedCreatedAt,
    },
    passages: [
      {
        id: passageId,
        paper_id: paperId,
        title: 'Synthetic Load Reading Passage',
        content: 'Deterministic passage used strictly for CBT payload sizing and render timing tests.',
        created_at: fixedCreatedAt,
      },
    ],
    questions: questions.map((item, idx) => ({
      id: item.id,
      paper_id: paperId,
      passage_id: idx === questionCount - 1 ? passageId : null,
      section: item.section,
      question_number: item.questionNumber,
      question_text: item.questionText,
      diagram_url: null,
      options: { ...item.options },
      marks: item.marks,
      negative_marks: item.negativeMarks,
      created_at: fixedCreatedAt,
    })),
  };

  return {
    examId,
    examSlug,
    subjectId,
    sectionId,
    paperId,
    targetClass: input.targetClass,
    durationMinutes,
    questions,
    publicPaperBundle,
  };
}

function sqlLiteral(val: string): string {
  return `'${val.replace(/'/g, "''")}'`;
}

/**
 * Generates idempotent SQL seed and teardown scripts strictly scoped to the
 * `load_s_%` username pattern and `d5100000-0000-4000-*` synthetic UUID range.
 * Never alters production or baseline sample seed records (`a0000000-...`).
 */
export function buildSyntheticSeedAndCleanupSql(input: {
  readonly cohort: readonly SyntheticStudentRecord[];
  readonly paperFixture: SyntheticPaperFixture;
  readonly precomputedArgon2PinHash?: string;
}): { readonly seedSql: string; readonly cleanupSql: string } {
  const { cohort, paperFixture } = input;
  const pinHashPlaceholder =
    input.precomputedArgon2PinHash ?? '$argon2id$v=19$m=19456,t=2,p=1$SYNTHETIC_LOAD_HASH_PLACEHOLDER';

  const profileRows: string[] = [];
  const roleRows: string[] = [];
  const guardianSeen = new Set<string>();
  const linkRows: string[] = [];
  const consentRows: string[] = [];
  const credRows: string[] = [];

  for (const s of cohort) {
    if (!guardianSeen.has(s.guardianId)) {
      guardianSeen.add(s.guardianId);
      profileRows.push(
        `(${sqlLiteral(s.guardianId)}, 'guardian', 'supabase_auth', ${sqlLiteral(`load-guard-${s.guardianId}`)}, 'Load Guardian', NULL, 'active')`
      );
      roleRows.push(`(${sqlLiteral(s.guardianId)}, 'guardian')`);
    }
    profileRows.push(
      `(${sqlLiteral(s.studentId)}, 'student', 'local_pin', NULL, ${sqlLiteral(s.displayName)}, ${s.targetClass}, 'active')`
    );
    roleRows.push(`(${sqlLiteral(s.studentId)}, 'student')`);
    linkRows.push(
      `(${sqlLiteral(s.guardianId)}, ${sqlLiteral(s.studentId)}, 'parent', 'active')`
    );
    consentRows.push(
      `(${sqlLiteral(s.studentId)}, ${sqlLiteral(s.guardianId)}, 'dpdp-load-v1', 'statutory_dpdp_verified', 'statutory_dpdp_verified', 'granted', now())`
    );
    credRows.push(
      `(${sqlLiteral(s.studentId)}, ${sqlLiteral(s.username)}, ${sqlLiteral(pinHashPlaceholder)}, now(), false, 0)`
    );
  }

  const seedSql = [
    'BEGIN;',
    '-- Synthetic Phase 5.1 Load-Test Cohort & Paper Seed (non-production only)',
    `INSERT INTO public.exams (id, slug, name, target_classes) VALUES (${sqlLiteral(paperFixture.examId)}, ${sqlLiteral(paperFixture.examSlug)}, ${sqlLiteral(paperFixture.examSlug.toUpperCase())}, ARRAY[6,9]) ON CONFLICT (slug) DO NOTHING;`,
    `INSERT INTO public.test_papers (id, exam_id, title, year, target_class, duration_minutes, total_marks, sections, is_published, is_student_visible, paper_origin) VALUES (${sqlLiteral(paperFixture.paperId)}, ${sqlLiteral(paperFixture.examId)}, ${sqlLiteral(paperFixture.publicPaperBundle.paper.title)}, 2025, ${paperFixture.targetClass}, ${paperFixture.durationMinutes}, ${paperFixture.publicPaperBundle.paper.total_marks}, ARRAY['Mathematics','Intelligence'], true, true, 'GENERATED_MOCK') ON CONFLICT (id) DO NOTHING;`,
    profileRows.length > 0
      ? `INSERT INTO public.profiles (id, account_type, auth_provider, external_subject_id, display_name, target_class, account_status) VALUES\n  ${profileRows.join(',\n  ')}\nON CONFLICT (id) DO NOTHING;`
      : '-- empty cohort',
    roleRows.length > 0
      ? `INSERT INTO public.user_roles (user_id, role) VALUES\n  ${roleRows.join(',\n  ')}\nON CONFLICT (user_id, role) DO NOTHING;`
      : '-- empty roles',
    linkRows.length > 0
      ? `INSERT INTO public.guardian_student_links (guardian_user_id, student_user_id, relationship_label, status) VALUES\n  ${linkRows.join(',\n  ')}\nON CONFLICT (guardian_user_id, student_user_id) DO NOTHING;`
      : '-- empty links',
    consentRows.length > 0
      ? `INSERT INTO public.consent_records (student_user_id, guardian_user_id, consent_version, verification_method, legal_assurance_level, consent_status, granted_at) VALUES\n  ${consentRows.join(',\n  ')};`
      : '-- empty consents',
    credRows.length > 0
      ? `INSERT INTO public.student_credentials (student_user_id, username, pin_hash, pin_updated_at, pin_reset_required, failed_pin_attempts) VALUES\n  ${credRows.join(',\n  ')}\nON CONFLICT (student_user_id) DO NOTHING;`
      : '-- empty credentials',
    'COMMIT;',
  ].join('\n\n');

  const cleanupSql = [
    'BEGIN;',
    '-- Strict load-test-only teardown matching load_s_% synthetic accounts',
    "DELETE FROM public.auth_sessions WHERE user_id IN (SELECT student_user_id FROM public.student_credentials WHERE username LIKE 'load_s_%');",
    "DELETE FROM public.attempt_evaluation_items WHERE evaluation_id IN (SELECT id FROM public.attempt_evaluations WHERE attempt_id IN (SELECT id FROM public.user_attempts WHERE user_id IN (SELECT student_user_id FROM public.student_credentials WHERE username LIKE 'load_s_%')));",
    "DELETE FROM public.attempt_evaluations WHERE attempt_id IN (SELECT id FROM public.user_attempts WHERE user_id IN (SELECT student_user_id FROM public.student_credentials WHERE username LIKE 'load_s_%'));",
    "DELETE FROM public.user_attempts WHERE user_id IN (SELECT student_user_id FROM public.student_credentials WHERE username LIKE 'load_s_%');",
    "DELETE FROM public.student_practice_sessions WHERE user_id IN (SELECT student_user_id FROM public.student_credentials WHERE username LIKE 'load_s_%');",
    "DELETE FROM public.student_credentials WHERE username LIKE 'load_s_%';",
    `DELETE FROM public.test_papers WHERE id = ${sqlLiteral(paperFixture.paperId)};`,
    'COMMIT;',
  ].join('\n');

  return { seedSql, cleanupSql };
}

const SENSITIVE_KEY_PATTERN =
  /(^|_)(pin|pin_hash|pinhash|service_role|supabase_service_role_key|student_session_secret|sessiontoken|rawsessiontoken|correct_option|correctoption|authorization)$/i;

const SENSITIVE_STRING_PATTERNS = [
  /ep-student-session=[^\s;,'"]+/gi,
  /SUPABASE_SERVICE_ROLE_KEY=[^\s;,'"]+/gi,
  /\bpin["']?\s*[:=]\s*["']?[0-9]{4,12}["']?/gi,
  /"(?:rawSessionToken|sessionToken|correct_option|correctOption)"\s*:\s*"[^"]+"/gi,
] as const;

export function redactSensitiveLoadTestValues(text: string): string {
  let out = text;
  out = out.replace(/ep-student-session=[^\s;,'"]+/gi, 'ep-student-session=[REDACTED]');
  out = out.replace(/SUPABASE_SERVICE_ROLE_KEY=[^\s;,'"]+/gi, 'SUPABASE_SERVICE_ROLE_KEY=[REDACTED]');
  out = out.replace(/\b(pin["']?\s*[:=]\s*["']?)[0-9]{4,12}(["']?)/gi, '$1[REDACTED]$2');
  out = out.replace(
    /("(?:rawSessionToken|sessionToken|correct_option|correctOption)"\s*:\s*")[^"]+(")/gi,
    '$1[REDACTED]$2'
  );
  return out;
}

function scanArtifactForSensitiveMaterial(node: unknown, pathLabel: string): void {
  if (node === null || node === undefined) return;
  if (typeof node === 'string') {
    for (const pattern of SENSITIVE_STRING_PATTERNS) {
      pattern.lastIndex = 0;
      if (pattern.test(node)) {
        throw new Error(`Load artifact contains sensitive credential/token pattern at ${pathLabel}.`);
      }
    }
    return;
  }
  if (Array.isArray(node)) {
    node.forEach((item, index) => scanArtifactForSensitiveMaterial(item, `${pathLabel}[${index}]`));
    return;
  }
  if (typeof node === 'object') {
    for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
      if (SENSITIVE_KEY_PATTERN.test(key)) {
        throw new Error(`Load artifact contains sensitive key "${key}" at ${pathLabel}.${key}.`);
      }
      scanArtifactForSensitiveMaterial(value, `${pathLabel}.${key}`);
    }
  }
}

export function assertLoadArtifactSafe(artifact: unknown): void {
  scanArtifactForSensitiveMaterial(artifact, 'root');
}
