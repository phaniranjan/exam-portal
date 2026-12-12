import fs from 'node:fs';
import path from 'node:path';

const ROOT_DIR = process.cwd();
const STATIC_DIR = path.join(ROOT_DIR, '.next', 'static');
const SERVER_TEST_APP_DIR = path.join(ROOT_DIR, '.next', 'server', 'app', 'test');
const SERVER_DASHBOARD_APP_DIR = path.join(ROOT_DIR, '.next', 'server', 'app', 'dashboard');
const SERVER_LOGIN_APP_DIR = path.join(ROOT_DIR, '.next', 'server', 'app', 'login');
const SERVER_RESULTS_APP_DIR = path.join(ROOT_DIR, '.next', 'server', 'app', 'results');
const SERVER_BOOKMARKS_APP_DIR = path.join(ROOT_DIR, '.next', 'server', 'app', 'bookmarks');
const SERVER_PRACTICE_APP_DIR = path.join(ROOT_DIR, '.next', 'server', 'app', 'practice');
const SERVER_ADMIN_APP_DIR = path.join(ROOT_DIR, '.next', 'server', 'app', 'admin');

const FORBIDDEN_PATTERNS = [
  'correct_option',
  'SUPABASE_SERVICE_ROLE_KEY',
  'NEXT_PUBLIC_SUPABASE_SERVICE_ROLE_KEY',
  'STUDENT_SESSION_SECRET',
  'NEXT_PUBLIC_STUDENT_SESSION_SECRET',
  'ep-student-session',
  'rawSessionToken',
  '@node-rs/argon2',
  'DUMMY_ARGON2ID_PIN_HASH',
  'pin_hash',
  'question_answer_keys',
  'Finding common denominator 8',
  'swifts can remain continuously airborne for 10 months',
  'Since 240 seconds',
];

function walkFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  const results = [];
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(fullPath));
    } else {
      results.push(fullPath);
    }
  }
  return results;
}

if (!fs.existsSync(STATIC_DIR)) {
  console.error('[verify:bundle] .next/static not found. Run `npm run build` first.');
  process.exit(1);
}

const staticFiles = walkFiles(STATIC_DIR).filter((file) =>
  /\.(js|mjs|css|json|html)$/i.test(file)
);

if (staticFiles.length === 0) {
  console.error('[verify:bundle] No built client assets found under .next/static.');
  process.exit(1);
}

const serverTestFiles = [
  ...walkFiles(SERVER_TEST_APP_DIR),
  ...walkFiles(SERVER_DASHBOARD_APP_DIR),
  ...walkFiles(SERVER_LOGIN_APP_DIR),
  ...walkFiles(SERVER_RESULTS_APP_DIR),
  ...walkFiles(SERVER_BOOKMARKS_APP_DIR),
  ...walkFiles(SERVER_PRACTICE_APP_DIR),
  ...walkFiles(SERVER_ADMIN_APP_DIR),
].filter((file) => /\.(html|rsc|meta)$/i.test(file));

const scanTargets = [...staticFiles, ...serverTestFiles];
const findings = [];

for (const filePath of scanTargets) {
  const contents = fs.readFileSync(filePath, 'utf8');
  for (const pattern of FORBIDDEN_PATTERNS) {
    if (contents.includes(pattern)) {
      findings.push({
        file: path.relative(ROOT_DIR, filePath),
        pattern,
      });
    }
  }
}

if (findings.length > 0) {
  console.error('[verify:bundle] Security leak detected in built client/RSC artifacts:');
  for (const finding of findings) {
    console.error(`  - ${finding.file} matched forbidden pattern "${finding.pattern}"`);
  }
  process.exit(1);
}

console.log(
  `[verify:bundle] Clean: scanned ${staticFiles.length} client assets and ${serverTestFiles.length} test RSC/HTML artifacts with 0 leaks.`
);
