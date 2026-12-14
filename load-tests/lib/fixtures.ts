import { createHash } from 'node:crypto';
import type { PublicExamPaperBundle } from '@/src/application/dto/exam';

export interface SyntheticStudentRecord {
  readonly index: number;
  readonly runId: string;
  readonly namespacePrefix: string;
  readonly studentId: string;
  readonly guardianId: string;
  readonly username: string;
  readonly displayName: string;
  readonly targetClass: 6 | 9;
  readonly birthYear: number;
}

export interface SyntheticPaperFixture {
  readonly runId: string;
  readonly namespacePrefix: string;
  readonly examId: string;
  readonly examSlug: string;
  readonly baseExamSlug: 'aissee' | 'jnvst';
  readonly subjectId: string;
  readonly sectionId: string;
  readonly paperId: string;
  readonly passageId: string;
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

export interface SyntheticRunManifest {
  readonly runId: string;
  readonly namespacePrefix: string;
  readonly usernamePrefix: string;
  readonly examId: string;
  readonly examSlug: string;
  readonly studentIds: readonly string[];
  readonly guardianIds: readonly string[];
  readonly usernames: readonly string[];
  readonly paperId: string;
  readonly passageIds: readonly string[];
  readonly questionIds: readonly string[];
  readonly questionVersionIds?: readonly string[];
  readonly answerKeyIds?: readonly string[];
  readonly subjectId: string;
  readonly sectionId: string;
  readonly includeQuestionBank?: boolean;
}

const SYNTHETIC_DEFAULT_PIN = '482915';

/**
 * Verifiable Argon2id PHC hash matching `src/infrastructure/auth/pinHasher.ts` for `SYNTHETIC_DEFAULT_PIN`.
 */
export const DEFAULT_SYNTHETIC_PIN_ARGON2ID_HASH =
  '$argon2id$v=19$m=19456,t=2,p=1$3tddpP1a97GqPa5FnHbQ7g$OZ2V40evO7bylEWBR5s7SP49KUUB2NVXJHVjqLEyaa4';

function normalizeRunId(rawRunPrefix: string): string {
  const clean = rawRunPrefix.replace(/[^a-z0-9_]/gi, '').toLowerCase();
  if (!clean) {
    throw new Error('runPrefix must contain at least one alphanumeric/underscore character.');
  }
  return clean.slice(0, 18);
}

/**
 * Computes a deterministic 6-hex-char run namespace (`d5xxxxxx`) from `runId`
 * so concurrent runs and reruns occupy distinct UUID ranges (`d5<6hex>-0000-4000-...`).
 */
export function computeRunNamespacePrefix(runId: string): string {
  const digest = createHash('sha256').update(`ep-load-run:${runId}`).digest('hex').slice(0, 6);
  return `d5${digest}`;
}

function deterministicRunUuid(namespacePrefix: string, roleHex: string, index: number): string {
  const padded = String(index).padStart(12, '0').slice(-12);
  return `${namespacePrefix}-0000-4000-${roleHex}-${padded}`;
}

export function getSyntheticDefaultPin(): string {
  return SYNTHETIC_DEFAULT_PIN;
}

/**
 * Generates deterministic, zero-PII synthetic students isolated inside a
 * per-run `load_s_<runId>_*` username prefix and per-run `d5<hash>` UUID namespace.
 */
export function buildSyntheticStudentCohort(input: {
  readonly count: number;
  readonly runPrefix: string;
  readonly targetClass: 6 | 9;
}): readonly SyntheticStudentRecord[] {
  const count = Math.max(1, Math.min(5000, Math.floor(input.count)));
  const runId = normalizeRunId(input.runPrefix);
  const namespacePrefix = computeRunNamespacePrefix(runId);
  const students: SyntheticStudentRecord[] = [];

  for (let i = 1; i <= count; i++) {
    const suffix = String(i).padStart(4, '0');
    students.push({
      index: i,
      runId,
      namespacePrefix,
      studentId: deterministicRunUuid(namespacePrefix, '8000', i),
      guardianId: deterministicRunUuid(namespacePrefix, '8100', Math.ceil(i / 2)),
      username: `load_s_${runId}_${suffix}`,
      displayName: `Load Student ${suffix}`,
      targetClass: input.targetClass,
      birthYear: input.targetClass === 6 ? 2015 : 2012,
    });
  }

  return students;
}

/**
 * Builds a run-scoped, answer-key-free public AISSEE/JNVST test paper fixture
 * with KaTeX expressions and a shared comprehension passage.
 */
export function buildSyntheticPaperFixture(input: {
  readonly examSlug?: 'aissee' | 'jnvst';
  readonly targetClass: 6 | 9;
  readonly questionCount?: number;
  readonly durationMinutes?: number;
  readonly runPrefix?: string;
}): SyntheticPaperFixture {
  const baseExamSlug = input.examSlug ?? 'aissee';
  const questionCount = Math.max(5, Math.min(150, input.questionCount ?? 50));
  const durationMinutes = input.durationMinutes ?? (input.targetClass === 6 ? 150 : 180);
  const runId = normalizeRunId(input.runPrefix ?? 'default');
  const namespacePrefix = computeRunNamespacePrefix(runId);
  const runSlugPart = runId.replace(/[^a-z0-9]/g, '') || 'run';
  const examSlug = `load-${runSlugPart}-${baseExamSlug}`;

  const examId = deterministicRunUuid(namespacePrefix, 'a001', baseExamSlug === 'aissee' ? 1 : 2);
  const subjectId = deterministicRunUuid(namespacePrefix, 'b000', input.targetClass);
  const sectionId = deterministicRunUuid(namespacePrefix, 'b100', input.targetClass);
  const paperId = deterministicRunUuid(namespacePrefix, 'a000', input.targetClass === 6 ? 101 : 102);
  const passageId = deterministicRunUuid(namespacePrefix, 'c000', 1);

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
    const id = deterministicRunUuid(namespacePrefix, '9000', q);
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
      name: `${baseExamSlug.toUpperCase()} Load (${runId})`,
      target_classes: [6, 9],
      created_at: fixedCreatedAt,
    },
    paper: {
      id: paperId,
      exam_id: examId,
      title: `Synthetic Load (${runId}) ${baseExamSlug.toUpperCase()} Class ${input.targetClass}`,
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
    runId,
    namespacePrefix,
    examId,
    examSlug,
    baseExamSlug,
    subjectId,
    sectionId,
    paperId,
    passageId,
    targetClass: input.targetClass,
    durationMinutes,
    questions,
    publicPaperBundle,
  };
}

function sqlLiteral(val: string): string {
  return `'${val.replace(/'/g, "''")}'`;
}

function sqlUuidList(ids: readonly string[]): string {
  return ids.map((id) => `${sqlLiteral(id)}::uuid`).join(', ');
}

/**
 * Generates idempotent per-run SQL seed statements and returns an explicit
 * ownership manifest so teardown only deletes objects owned by this run.
 */
export function buildSyntheticSeedSql(input: {
  readonly runId: string;
  readonly cohort: readonly SyntheticStudentRecord[];
  readonly paperFixture: SyntheticPaperFixture;
  readonly precomputedArgon2PinHash?: string;
  readonly includeQuestionBank?: boolean;
}): { readonly seedSql: string; readonly manifest: SyntheticRunManifest } {
  const runId = normalizeRunId(input.runId);
  const expectedPrefix = computeRunNamespacePrefix(runId);
  const { cohort, paperFixture } = input;
  const includeQuestionBank = Boolean(input.includeQuestionBank);

  if (cohort.length === 0) {
    throw new Error('Cannot seed an empty synthetic student cohort.');
  }
  if (paperFixture.namespacePrefix !== expectedPrefix) {
    throw new Error(
      `Paper fixture namespace "${paperFixture.namespacePrefix}" does not match runId "${runId}" (${expectedPrefix}).`
    );
  }
  for (const s of cohort) {
    if (s.namespacePrefix !== expectedPrefix || !s.username.startsWith(`load_s_${runId}_`)) {
      throw new Error(`Student "${s.username}" does not belong to run "${runId}".`);
    }
  }

  const pinHash = input.precomputedArgon2PinHash ?? DEFAULT_SYNTHETIC_PIN_ARGON2ID_HASH;

  const profileRows: string[] = [];
  const roleRows: string[] = [];
  const guardianIds = new Set<string>();
  const linkRows: string[] = [];
  const consentRows: string[] = [];
  const credRows: string[] = [];

  for (const s of cohort) {
    if (!guardianIds.has(s.guardianId)) {
      guardianIds.add(s.guardianId);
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
      `(${sqlLiteral(s.studentId)}, ${sqlLiteral(s.username)}, ${sqlLiteral(pinHash)}, now(), false, 0)`
    );
  }

  const questionVersionIds = paperFixture.questions.map((_, i) =>
    deterministicRunUuid(expectedPrefix, '9100', i + 1)
  );
  const answerKeyIds = paperFixture.questions.map((_, i) =>
    deterministicRunUuid(expectedPrefix, '9200', i + 1)
  );

  const manifest: SyntheticRunManifest = {
    runId,
    namespacePrefix: expectedPrefix,
    usernamePrefix: `load_s_${runId}_`,
    examId: paperFixture.examId,
    examSlug: paperFixture.examSlug,
    studentIds: cohort.map((s) => s.studentId),
    guardianIds: Array.from(guardianIds),
    usernames: cohort.map((s) => s.username),
    paperId: paperFixture.paperId,
    passageIds: [paperFixture.passageId],
    questionIds: paperFixture.questions.map((q) => q.id),
    questionVersionIds,
    answerKeyIds,
    subjectId: paperFixture.subjectId,
    sectionId: paperFixture.sectionId,
    includeQuestionBank,
  };

  const allProfileIdsSql = sqlUuidList([...manifest.studentIds, ...manifest.guardianIds]);
  const studentIdSql = sqlUuidList(manifest.studentIds);
  const usernameListSql = manifest.usernames.map((u) => sqlLiteral(u)).join(', ');

  const questionBankStatements: string[] = [];
  if (includeQuestionBank) {
    const passageSql = `INSERT INTO public.passages (id, paper_id, title, content) VALUES (${sqlLiteral(paperFixture.passageId)}, ${sqlLiteral(paperFixture.paperId)}, 'Synthetic Load Reading Passage', 'Deterministic passage used strictly for CBT payload sizing and render timing tests.');`;

    const questionRows = paperFixture.questions.map(
      (q, idx) =>
        `(${sqlLiteral(q.id)}, ${sqlLiteral(paperFixture.paperId)}, ${idx === paperFixture.questions.length - 1 ? sqlLiteral(paperFixture.passageId) : 'NULL'}, ${sqlLiteral(q.section)}, ${q.questionNumber}, ${sqlLiteral(q.questionText)}, NULL, ${sqlLiteral(JSON.stringify(q.options))}::jsonb, 'A', ${q.marks}, ${q.negativeMarks}, 'Synthetic answer explanation.')`
    );

    const versionRows = paperFixture.questions.map((q, idx) =>
      `(${sqlLiteral(questionVersionIds[idx]!)}, ${sqlLiteral(q.id)}, 1, ${sqlLiteral(paperFixture.examId)}, ${paperFixture.targetClass}, ${sqlLiteral(paperFixture.subjectId)}, ${sqlLiteral(paperFixture.sectionId)}, ${sqlLiteral(q.section)}, 'Arithmetic', 'medium', 'single_choice', 'SEED_IMPORT', 'published', ${idx === paperFixture.questions.length - 1 ? sqlLiteral(paperFixture.passageId) : 'NULL'}, ${sqlLiteral(q.questionText)}, ${sqlLiteral(JSON.stringify(q.options))}::jsonb, NULL, 2025, NULL, NULL, NULL, NULL, now(), now())`
    );

    const answerKeyRows = paperFixture.questions.map(
      (q, idx) =>
        `(${sqlLiteral(answerKeyIds[idx]!)}, ${sqlLiteral(q.id)}, ${sqlLiteral(questionVersionIds[idx]!)}, 1, true, 'A', ${q.marks}, ${q.negativeMarks}, 'Synthetic explanation')`
    );

    const paperQuestionRows = paperFixture.questions.map(
      (q, idx) =>
        `(${sqlLiteral(paperFixture.paperId)}, ${sqlLiteral(q.id)}, ${sqlLiteral(questionVersionIds[idx]!)}, ${q.questionNumber}, ${sqlLiteral(paperFixture.sectionId)}, ${sqlLiteral(q.section)}, ${sqlLiteral(paperFixture.subjectId)}, 'Arithmetic', 'medium', ${q.marks}, ${q.negativeMarks})`
    );

    questionBankStatements.push(
      passageSql,
      `INSERT INTO public.questions (id, paper_id, passage_id, section, question_number, question_text, diagram_url, options, correct_option, marks, negative_marks, explanation) VALUES\n  ${questionRows.join(',\n  ')};`,
      `INSERT INTO public.question_versions (id, question_id, version_number, exam_id, target_class, subject_id, section_id, section_name, topic_label, difficulty, question_type, origin_source, lifecycle_status, passage_id, question_text, options, diagram_url, origin_year, prepared_by, reviewed_by, approved_by, published_by, approved_at, published_at) VALUES\n  ${versionRows.join(',\n  ')};`,
      `INSERT INTO public.question_answer_keys (id, question_id, question_version_id, revision_number, is_current, correct_option, marks, negative_marks, explanation) VALUES\n  ${answerKeyRows.join(',\n  ')};`,
      `INSERT INTO public.test_paper_questions (paper_id, question_id, question_version_id, question_number, section_id, section_name, subject_id, topic_label, difficulty, marks, negative_marks) VALUES\n  ${paperQuestionRows.join(',\n  ')};`
    );
  }

  const seedSql = [
    'BEGIN;',
    `-- Synthetic Phase 5.2 Load-Test Run Seed (runId=${runId}, namespace=${expectedPrefix})`,
    "SET LOCAL lock_timeout = '5s';",
    `SELECT pg_advisory_xact_lock(hashtext('ep-load-run-seed'), hashtext(${sqlLiteral(runId)}));`,
    'DO $$',
    'BEGIN',
    '  IF EXISTS (',
    '    SELECT 1 FROM public.exams e',
    `    WHERE e.id = ${sqlLiteral(paperFixture.examId)}::uuid`,
    `       OR e.slug = ${sqlLiteral(paperFixture.examSlug)}`,
    '  ) THEN',
    `    RAISE EXCEPTION 'Refusing load seed: pre-existing exam conflict for run % (namespace %). Clean up or use a fresh runId.', ${sqlLiteral(runId)}, ${sqlLiteral(expectedPrefix)} USING ERRCODE = 'P0409';`,
    '  END IF;',
    '  IF EXISTS (',
    `    SELECT 1 FROM public.test_papers tp WHERE tp.id = ${sqlLiteral(paperFixture.paperId)}::uuid`,
    '  ) THEN',
    `    RAISE EXCEPTION 'Refusing load seed: pre-existing paper conflict for run % (namespace %). Clean up or use a fresh runId.', ${sqlLiteral(runId)}, ${sqlLiteral(expectedPrefix)} USING ERRCODE = 'P0409';`,
    '  END IF;',
    '  IF EXISTS (',
    `    SELECT 1 FROM public.profiles p WHERE p.id IN (${allProfileIdsSql})`,
    '  ) THEN',
    `    RAISE EXCEPTION 'Refusing load seed: pre-existing profile IDs detected for run % (namespace %). Clean up or use a fresh runId.', ${sqlLiteral(runId)}, ${sqlLiteral(expectedPrefix)} USING ERRCODE = 'P0409';`,
    '  END IF;',
    '  IF EXISTS (',
    '    SELECT 1 FROM public.student_credentials sc',
    `    WHERE sc.student_user_id IN (${studentIdSql})`,
    `       OR LOWER(sc.username) IN (${usernameListSql})`,
    '  ) THEN',
    `    RAISE EXCEPTION 'Refusing load seed: pre-existing student credentials detected for run % (namespace %). Clean up or use a fresh runId.', ${sqlLiteral(runId)}, ${sqlLiteral(expectedPrefix)} USING ERRCODE = 'P0409';`,
    '  END IF;',
    'END $$;',
    `INSERT INTO public.exams (id, slug, name, target_classes) VALUES (${sqlLiteral(paperFixture.examId)}, ${sqlLiteral(paperFixture.examSlug)}, ${sqlLiteral(`${paperFixture.baseExamSlug.toUpperCase()} Load (${runId})`)}, ARRAY[6,9]);`,
    `INSERT INTO public.subjects (id, exam_id, target_class, slug, name, display_order, is_active) VALUES (${sqlLiteral(paperFixture.subjectId)}, ${sqlLiteral(paperFixture.examId)}, ${paperFixture.targetClass}, 'mathematics', 'Mathematics', 1, true);`,
    `INSERT INTO public.exam_sections (id, exam_id, target_class, subject_id, slug, name, display_order, default_question_count, default_marks_per_question, is_active) VALUES (${sqlLiteral(paperFixture.sectionId)}, ${sqlLiteral(paperFixture.examId)}, ${paperFixture.targetClass}, ${sqlLiteral(paperFixture.subjectId)}, 'mathematics', 'Mathematics', 1, ${paperFixture.questions.length}, ${paperFixture.targetClass === 6 ? 3 : 4}, true);`,
    `INSERT INTO public.test_papers (id, exam_id, title, year, target_class, duration_minutes, total_marks, sections, is_published, is_student_visible, paper_origin) VALUES (${sqlLiteral(paperFixture.paperId)}, ${sqlLiteral(paperFixture.examId)}, ${sqlLiteral(paperFixture.publicPaperBundle.paper.title)}, 2025, ${paperFixture.targetClass}, ${paperFixture.durationMinutes}, ${paperFixture.publicPaperBundle.paper.total_marks}, ARRAY['Mathematics','Intelligence'], true, true, 'CURATED_CUSTOM');`,
    ...questionBankStatements,
    `INSERT INTO public.profiles (id, account_type, auth_provider, external_subject_id, display_name, target_class, account_status) VALUES\n  ${profileRows.join(',\n  ')};`,
    `INSERT INTO public.user_roles (user_id, role) VALUES\n  ${roleRows.join(',\n  ')};`,
    `INSERT INTO public.guardian_student_links (guardian_user_id, student_user_id, relationship_label, status) VALUES\n  ${linkRows.join(',\n  ')};`,
    `INSERT INTO public.consent_records (student_user_id, guardian_user_id, consent_version, verification_method, legal_assurance_level, consent_status, granted_at) VALUES\n  ${consentRows.join(',\n  ')};`,
    `INSERT INTO public.student_credentials (student_user_id, username, pin_hash, pin_updated_at, pin_reset_required, failed_pin_attempts) VALUES\n  ${credRows.join(',\n  ')};`,
    'COMMIT;',
  ].join('\n\n');

  return { seedSql, manifest };
}

function assertSyntheticRunOwnedId(id: string, expectedNamespacePrefix: string, label: string): void {
  const re = new RegExp(`^${expectedNamespacePrefix}-0000-4000-[0-9a-f]{4}-[0-9a-f]{12}$`);
  if (!re.test(id)) {
    throw new Error(
      `Refusing teardown: ${label} "${id}" is a non-synthetic ID or outside run namespace "${expectedNamespacePrefix}".`
    );
  }
}

/**
 * Generates fail-closed SQL teardown scoped strictly to the explicit IDs recorded in
 * `SyntheticRunManifest` and verifies run ownership in PostgreSQL before deleting.
 */
export function buildSyntheticCleanupSql(manifest: SyntheticRunManifest): string {
  if (
    !manifest ||
    !manifest.runId ||
    !manifest.examId ||
    !manifest.examSlug ||
    manifest.studentIds.length === 0 ||
    manifest.usernames.length === 0
  ) {
    throw new Error('Refusing teardown: non-empty SyntheticRunManifest with exam ownership is required.');
  }
  const normalizedRunId = normalizeRunId(manifest.runId);
  const expectedPrefix = computeRunNamespacePrefix(normalizedRunId);
  if (manifest.namespacePrefix !== expectedPrefix) {
    throw new Error(
      `Refusing teardown: manifest namespace "${manifest.namespacePrefix}" does not match runId "${manifest.runId}".`
    );
  }

  for (const id of manifest.studentIds) assertSyntheticRunOwnedId(id, expectedPrefix, 'studentId');
  for (const id of manifest.guardianIds) assertSyntheticRunOwnedId(id, expectedPrefix, 'guardianId');
  for (const id of manifest.passageIds) assertSyntheticRunOwnedId(id, expectedPrefix, 'passageId');
  for (const id of manifest.questionIds) assertSyntheticRunOwnedId(id, expectedPrefix, 'questionId');
  assertSyntheticRunOwnedId(manifest.paperId, expectedPrefix, 'paperId');
  assertSyntheticRunOwnedId(manifest.examId, expectedPrefix, 'examId');

  const expectedSlugPrefix = `load-${normalizedRunId.replace(/[^a-z0-9]/g, '') || 'run'}-`;
  if (!manifest.examSlug.startsWith(expectedSlugPrefix)) {
    throw new Error(
      `Refusing teardown: examSlug "${manifest.examSlug}" lacks run-owned prefix "${expectedSlugPrefix}".`
    );
  }

  const expectedUserPrefix = `load_s_${normalizedRunId}_`;
  for (const u of manifest.usernames) {
    if (!u.startsWith(expectedUserPrefix)) {
      throw new Error(`Refusing teardown: username "${u}" lacks ownership prefix "${expectedUserPrefix}".`);
    }
  }

  const studentIdSql = sqlUuidList(manifest.studentIds);
  const guardianIdSql = manifest.guardianIds.length > 0 ? sqlUuidList(manifest.guardianIds) : null;
  const userPrefixPattern = `${expectedUserPrefix}%`;
  const questionIdSql =
    manifest.questionIds.length > 0 ? sqlUuidList(manifest.questionIds) : 'NULL::uuid';
  const passageIdSql =
    manifest.passageIds.length > 0 ? sqlUuidList(manifest.passageIds) : 'NULL::uuid';

  return [
    'BEGIN;',
    `-- Ownership-verified 20-table-aware manifest cleanup for runId=${manifest.runId} (namespace=${expectedPrefix})`,
    "SET LOCAL lock_timeout = '5s';",
    `SELECT pg_advisory_xact_lock(hashtext('ep-load-run-seed'), hashtext(${sqlLiteral(normalizedRunId)}));`,
    'DO $$',
    'BEGIN',
    '  IF EXISTS (',
    '    SELECT 1 FROM public.student_credentials sc',
    `    WHERE sc.student_user_id IN (${studentIdSql})`,
    `      AND sc.username NOT LIKE ${sqlLiteral(userPrefixPattern)}`,
    '  ) THEN',
    `    RAISE EXCEPTION 'Refusing teardown: manifest contains non-owned credential rows for run %', ${sqlLiteral(manifest.runId)};`,
    '  END IF;',
    '  IF EXISTS (',
    '    SELECT 1 FROM public.exams e',
    `    WHERE e.id = ${sqlLiteral(manifest.examId)}::uuid`,
    `      AND e.slug <> ${sqlLiteral(manifest.examSlug)}`,
    '  ) THEN',
    `    RAISE EXCEPTION 'Refusing teardown: manifest examId % does not match expected slug %', ${sqlLiteral(manifest.examId)}, ${sqlLiteral(manifest.examSlug)};`,
    '  END IF;',
    'END $$;',
    `DELETE FROM public.auth_sessions WHERE user_id IN (${studentIdSql});`,
    `DELETE FROM public.user_attempts ua WHERE ua.user_id IN (${studentIdSql}) AND NOT EXISTS (SELECT 1 FROM public.attempt_evaluations ae WHERE ae.attempt_id = ua.id);`,
    `DELETE FROM public.student_credentials WHERE student_user_id IN (${studentIdSql}) AND username LIKE ${sqlLiteral(userPrefixPattern)};`,
    `DELETE FROM public.consent_records WHERE student_user_id IN (${studentIdSql});`,
    `DELETE FROM public.guardian_student_links WHERE student_user_id IN (${studentIdSql});`,
    `DELETE FROM public.user_roles ur WHERE ur.user_id IN (${studentIdSql});`,
    guardianIdSql
      ? `DELETE FROM public.user_roles ur WHERE ur.user_id IN (${guardianIdSql}) AND NOT EXISTS (SELECT 1 FROM public.guardian_student_links gsl WHERE gsl.guardian_user_id = ur.user_id);`
      : '-- no guardian roles',
    'DO $$ BEGIN',
    `  IF NOT EXISTS (SELECT 1 FROM public.user_attempts WHERE paper_id = ${sqlLiteral(manifest.paperId)}::uuid)`,
    `     AND EXISTS (SELECT 1 FROM public.test_papers WHERE id = ${sqlLiteral(manifest.paperId)}::uuid AND lifecycle_status NOT IN ('approved', 'published', 'archived')) THEN`,
    `    DELETE FROM public.test_paper_questions WHERE paper_id = ${sqlLiteral(manifest.paperId)}::uuid;`,
    '  END IF;',
    'END $$;',
    `DELETE FROM public.questions q WHERE q.id IN (${questionIdSql}) AND NOT EXISTS (SELECT 1 FROM public.question_versions qv WHERE qv.question_id = q.id) AND NOT EXISTS (SELECT 1 FROM public.question_answer_keys qak WHERE qak.question_id = q.id) AND NOT EXISTS (SELECT 1 FROM public.test_paper_questions tpq WHERE tpq.question_id = q.id) AND NOT EXISTS (SELECT 1 FROM public.attempt_evaluation_items aei WHERE aei.question_id = q.id);`,
    `DELETE FROM public.passages p WHERE p.id IN (${passageIdSql}) AND NOT EXISTS (SELECT 1 FROM public.questions q WHERE q.passage_id = p.id) AND NOT EXISTS (SELECT 1 FROM public.question_versions qv WHERE qv.passage_id = p.id);`,
    `DELETE FROM public.profiles p WHERE p.id IN (${studentIdSql}) AND NOT EXISTS (SELECT 1 FROM public.user_attempts ua WHERE ua.user_id = p.id) AND NOT EXISTS (SELECT 1 FROM public.student_practice_sessions sps WHERE sps.user_id = p.id);`,
    guardianIdSql
      ? `DELETE FROM public.profiles p WHERE p.id IN (${guardianIdSql}) AND NOT EXISTS (SELECT 1 FROM public.consent_records cr WHERE cr.guardian_user_id = p.id) AND NOT EXISTS (SELECT 1 FROM public.guardian_student_links gsl WHERE gsl.guardian_user_id = p.id);`
      : '-- no guardians',
    `DELETE FROM public.test_papers tp WHERE tp.id = ${sqlLiteral(manifest.paperId)}::uuid AND tp.exam_id = ${sqlLiteral(manifest.examId)}::uuid AND NOT EXISTS (SELECT 1 FROM public.user_attempts ua WHERE ua.paper_id = tp.id) AND NOT EXISTS (SELECT 1 FROM public.questions q WHERE q.paper_id = tp.id) AND NOT EXISTS (SELECT 1 FROM public.test_paper_questions tpq WHERE tpq.paper_id = tp.id);`,
    `DELETE FROM public.exam_sections es WHERE es.id = ${sqlLiteral(manifest.sectionId)}::uuid AND es.exam_id = ${sqlLiteral(manifest.examId)}::uuid AND NOT EXISTS (SELECT 1 FROM public.question_versions qv WHERE qv.section_id = es.id) AND NOT EXISTS (SELECT 1 FROM public.test_paper_questions tpq WHERE tpq.section_id = es.id);`,
    `DELETE FROM public.subjects s WHERE s.id = ${sqlLiteral(manifest.subjectId)}::uuid AND s.exam_id = ${sqlLiteral(manifest.examId)}::uuid AND NOT EXISTS (SELECT 1 FROM public.question_versions qv WHERE qv.subject_id = s.id) AND NOT EXISTS (SELECT 1 FROM public.student_practice_sessions sps WHERE sps.subject_id = s.id) AND NOT EXISTS (SELECT 1 FROM public.exam_sections es WHERE es.subject_id = s.id);`,
    `DELETE FROM public.exams e WHERE e.id = ${sqlLiteral(manifest.examId)}::uuid AND e.slug = ${sqlLiteral(manifest.examSlug)} AND NOT EXISTS (SELECT 1 FROM public.test_papers tp WHERE tp.exam_id = e.id) AND NOT EXISTS (SELECT 1 FROM public.subjects s WHERE s.exam_id = e.id) AND NOT EXISTS (SELECT 1 FROM public.question_versions qv WHERE qv.exam_id = e.id);`,
    'COMMIT;',
  ].join('\n');
}

export type SyntheticCleanupStatus =
  | 'NOT_REQUIRED'
  | 'VERIFIED'
  | 'FAILED'
  | 'REQUIRES_DB_RESET';

export interface SyntheticCleanupVerificationCounts {
  readonly remaining_profiles: number;
  readonly remaining_user_roles: number;
  readonly remaining_credentials: number;
  readonly remaining_auth_sessions: number;
  readonly remaining_consent_records: number;
  readonly remaining_guardian_student_links: number;
  readonly remaining_exams: number;
  readonly remaining_subjects: number;
  readonly remaining_exam_sections: number;
  readonly remaining_test_papers: number;
  readonly remaining_passages: number;
  readonly remaining_questions: number;
  readonly remaining_test_paper_questions: number;
  readonly remaining_user_attempts: number;
  readonly immutable_question_versions: number;
  readonly immutable_question_answer_keys: number;
  readonly immutable_attempt_evaluations: number;
  readonly immutable_attempt_evaluation_items: number;
  readonly immutable_practice_sessions: number;
  readonly immutable_practice_session_items: number;
}

export interface SyntheticCleanupVerificationResult {
  readonly status: SyntheticCleanupStatus;
  readonly verifiedClean: boolean;
  readonly mutableResidualCount: number;
  readonly immutableResidualCount: number;
  readonly requiresEphemeralDbReset: boolean;
  readonly tableResiduals?: SyntheticCleanupVerificationCounts;
  readonly details: readonly string[];
}

export function buildSyntheticCleanupVerificationSql(manifest: SyntheticRunManifest): string {
  const studentIdSql = sqlUuidList(manifest.studentIds);
  const allProfileIdsSql = sqlUuidList([...manifest.studentIds, ...manifest.guardianIds]);
  const questionIdSql =
    manifest.questionIds.length > 0 ? sqlUuidList(manifest.questionIds) : 'NULL::uuid';
  const passageIdSql =
    manifest.passageIds.length > 0 ? sqlUuidList(manifest.passageIds) : 'NULL::uuid';

  return [
    `-- Post-cleanup 20-table verification query for runId=${manifest.runId} (namespace=${manifest.namespacePrefix})`,
    'SELECT',
    `  (SELECT COUNT(*)::int FROM public.profiles WHERE id IN (${allProfileIdsSql})) AS remaining_profiles,`,
    `  (SELECT COUNT(*)::int FROM public.user_roles WHERE user_id IN (${allProfileIdsSql})) AS remaining_user_roles,`,
    `  (SELECT COUNT(*)::int FROM public.student_credentials WHERE student_user_id IN (${studentIdSql}) OR username LIKE ${sqlLiteral(`${manifest.usernamePrefix}%`)}) AS remaining_credentials,`,
    `  (SELECT COUNT(*)::int FROM public.auth_sessions WHERE user_id IN (${studentIdSql})) AS remaining_auth_sessions,`,
    `  (SELECT COUNT(*)::int FROM public.consent_records WHERE student_user_id IN (${studentIdSql})) AS remaining_consent_records,`,
    `  (SELECT COUNT(*)::int FROM public.guardian_student_links WHERE student_user_id IN (${studentIdSql})) AS remaining_guardian_student_links,`,
    `  (SELECT COUNT(*)::int FROM public.exams WHERE id = ${sqlLiteral(manifest.examId)}::uuid OR slug = ${sqlLiteral(manifest.examSlug)}) AS remaining_exams,`,
    `  (SELECT COUNT(*)::int FROM public.subjects WHERE id = ${sqlLiteral(manifest.subjectId)}::uuid) AS remaining_subjects,`,
    `  (SELECT COUNT(*)::int FROM public.exam_sections WHERE id = ${sqlLiteral(manifest.sectionId)}::uuid) AS remaining_exam_sections,`,
    `  (SELECT COUNT(*)::int FROM public.test_papers WHERE id = ${sqlLiteral(manifest.paperId)}::uuid) AS remaining_test_papers,`,
    `  (SELECT COUNT(*)::int FROM public.passages WHERE id IN (${passageIdSql})) AS remaining_passages,`,
    `  (SELECT COUNT(*)::int FROM public.questions WHERE id IN (${questionIdSql})) AS remaining_questions,`,
    `  (SELECT COUNT(*)::int FROM public.test_paper_questions WHERE paper_id = ${sqlLiteral(manifest.paperId)}::uuid) AS remaining_test_paper_questions,`,
    `  (SELECT COUNT(*)::int FROM public.user_attempts WHERE user_id IN (${studentIdSql}) OR paper_id = ${sqlLiteral(manifest.paperId)}::uuid) AS remaining_user_attempts,`,
    `  (SELECT COUNT(*)::int FROM public.question_versions WHERE question_id IN (${questionIdSql})) AS immutable_question_versions,`,
    `  (SELECT COUNT(*)::int FROM public.question_answer_keys WHERE question_id IN (${questionIdSql})) AS immutable_question_answer_keys,`,
    `  (SELECT COUNT(*)::int FROM public.attempt_evaluations ae JOIN public.user_attempts ua ON ua.id = ae.attempt_id WHERE ua.user_id IN (${studentIdSql}) OR ua.paper_id = ${sqlLiteral(manifest.paperId)}::uuid) AS immutable_attempt_evaluations,`,
    `  (SELECT COUNT(*)::int FROM public.attempt_evaluation_items aei JOIN public.attempt_evaluations ae ON ae.id = aei.evaluation_id JOIN public.user_attempts ua ON ua.id = ae.attempt_id WHERE ua.user_id IN (${studentIdSql}) OR ua.paper_id = ${sqlLiteral(manifest.paperId)}::uuid) AS immutable_attempt_evaluation_items,`,
    `  (SELECT COUNT(*)::int FROM public.student_practice_sessions WHERE user_id IN (${studentIdSql})) AS immutable_practice_sessions,`,
    `  (SELECT COUNT(*)::int FROM public.student_practice_session_items spsi JOIN public.student_practice_sessions sps ON sps.id = spsi.session_id WHERE sps.user_id IN (${studentIdSql})) AS immutable_practice_session_items;`,
  ].join('\n');
}

export function evaluateCleanupVerification(
  counts: SyntheticCleanupVerificationCounts
): SyntheticCleanupVerificationResult {
  const criticalMutableResiduals =
    counts.remaining_credentials +
    counts.remaining_auth_sessions +
    counts.remaining_consent_records +
    counts.remaining_guardian_student_links +
    counts.remaining_user_roles;

  const mutableResidualCount =
    counts.remaining_profiles +
    counts.remaining_user_roles +
    counts.remaining_credentials +
    counts.remaining_auth_sessions +
    counts.remaining_consent_records +
    counts.remaining_guardian_student_links +
    counts.remaining_exams +
    counts.remaining_subjects +
    counts.remaining_exam_sections +
    counts.remaining_test_papers +
    counts.remaining_passages +
    counts.remaining_questions +
    counts.remaining_test_paper_questions +
    counts.remaining_user_attempts;

  const immutableResidualCount =
    counts.immutable_question_versions +
    counts.immutable_question_answer_keys +
    counts.immutable_attempt_evaluations +
    counts.immutable_attempt_evaluation_items +
    counts.immutable_practice_sessions +
    counts.immutable_practice_session_items;

  const details: string[] = [];
  if (mutableResidualCount > 0) {
    details.push(
      `Mutable synthetic residuals remain (creds=${counts.remaining_credentials}, auth_sessions=${counts.remaining_auth_sessions}, profiles=${counts.remaining_profiles}, roles=${counts.remaining_user_roles}, consents=${counts.remaining_consent_records}, links=${counts.remaining_guardian_student_links}, exams=${counts.remaining_exams}, subjects=${counts.remaining_subjects}, sections=${counts.remaining_exam_sections}, papers=${counts.remaining_test_papers}, passages=${counts.remaining_passages}, questions=${counts.remaining_questions}, paper_questions=${counts.remaining_test_paper_questions}, attempts=${counts.remaining_user_attempts}).`
    );
  }
  if (immutableResidualCount > 0) {
    details.push(
      `Immutable synthetic records remain (question_versions=${counts.immutable_question_versions}, answer_keys=${counts.immutable_question_answer_keys}, attempt_evaluations=${counts.immutable_attempt_evaluations}, eval_items=${counts.immutable_attempt_evaluation_items}, practice_sessions=${counts.immutable_practice_sessions}, practice_items=${counts.immutable_practice_session_items}); ephemeral DB reset/restore required.`
    );
  }

  let status: SyntheticCleanupStatus;
  if (criticalMutableResiduals > 0 || (mutableResidualCount > 0 && immutableResidualCount === 0)) {
    status = 'FAILED';
  } else if (immutableResidualCount > 0) {
    status = 'REQUIRES_DB_RESET';
  } else {
    status = 'VERIFIED';
  }

  return {
    status,
    verifiedClean: status === 'VERIFIED',
    mutableResidualCount,
    immutableResidualCount,
    requiresEphemeralDbReset: immutableResidualCount > 0,
    tableResiduals: counts,
    details,
  };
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
