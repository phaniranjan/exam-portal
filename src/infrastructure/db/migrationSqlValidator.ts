import crypto from 'node:crypto';

export interface PreparedTransactionalMigration {
  readonly version: string;
  readonly checksumSha256: string;
  readonly transactionalBody: string;
}

interface TopLevelStatement {
  readonly start: number;
  readonly end: number;
  readonly words: readonly string[];
}

function isIdentStart(ch: string): boolean {
  return (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || ch === '_';
}

function isIdentPart(ch: string): boolean {
  return isIdentStart(ch) || (ch >= '0' && ch <= '9') || ch === '$';
}

function matchDollarTag(sql: string, pos: number): string | null {
  if (sql[pos] !== '$') return null;
  let i = pos + 1;
  if (i < sql.length && sql[i] === '$') {
    return '$$';
  }
  if (i >= sql.length || !isIdentStart(sql[i]!)) {
    return null;
  }
  i += 1;
  while (i < sql.length && (isIdentPart(sql[i]!) && sql[i] !== '$')) {
    i += 1;
  }
  if (i < sql.length && sql[i] === '$') {
    return sql.slice(pos, i + 1);
  }
  return null;
}

/**
 * Lexes PostgreSQL SQL into top-level semicolon-terminated statements outside comments,
 * single-quoted strings, double-quoted identifiers, and $tag$...$tag$ dollar-quoted blocks.
 */
function scanTopLevelStatements(sql: string): TopLevelStatement[] {
  const statements: TopLevelStatement[] = [];
  let stmtStart: number | null = null;
  let words: string[] = [];
  let i = 0;

  while (i < sql.length) {
    const ch = sql[i]!;

    // Whitespace
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\f') {
      i += 1;
      continue;
    }

    // Single-line comment
    if (ch === '-' && sql[i + 1] === '-') {
      i += 2;
      while (i < sql.length && sql[i] !== '\n') {
        i += 1;
      }
      continue;
    }

    // Nested PostgreSQL block comment /* ... */
    if (ch === '/' && sql[i + 1] === '*') {
      let depth = 1;
      i += 2;
      while (i < sql.length && depth > 0) {
        if (sql[i] === '/' && sql[i + 1] === '*') {
          depth += 1;
          i += 2;
        } else if (sql[i] === '*' && sql[i + 1] === '/') {
          depth -= 1;
          i += 2;
        } else {
          i += 1;
        }
      }
      if (depth > 0) {
        throw new Error('Unterminated block comment /* ... */ in SQL migration.');
      }
      continue;
    }

    if (stmtStart === null) {
      stmtStart = i;
    }

    // Single-quoted string literal (including E'...' escapes)
    if (ch === '\'' || ((ch === 'e' || ch === 'E') && sql[i + 1] === '\'')) {
      const isEscaped = ch === 'e' || ch === 'E';
      i += isEscaped ? 2 : 1;
      while (i < sql.length) {
        if (isEscaped && sql[i] === '\\') {
          i += 2;
          continue;
        }
        if (sql[i] === '\'') {
          if (sql[i + 1] === '\'') {
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }

    // Double-quoted identifier
    if (ch === '"') {
      i += 1;
      while (i < sql.length) {
        if (sql[i] === '"') {
          if (sql[i + 1] === '"') {
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }

    // Dollar-quoted string ($tag$...$tag$)
    const dollarTag = matchDollarTag(sql, i);
    if (dollarTag) {
      i += dollarTag.length;
      const closeIdx = sql.indexOf(dollarTag, i);
      if (closeIdx === -1) {
        throw new Error(`Unterminated dollar-quoted block ${dollarTag} in SQL migration.`);
      }
      i = closeIdx + dollarTag.length;
      continue;
    }

    // Semicolon statement terminator
    if (ch === ';') {
      if (words.length > 0 && stmtStart !== null) {
        statements.push({ start: stmtStart, end: i + 1, words });
      }
      stmtStart = null;
      words = [];
      i += 1;
      continue;
    }

    // Bare unquoted keyword / identifier
    if (isIdentStart(ch)) {
      const wordStart = i;
      i += 1;
      while (i < sql.length && isIdentPart(sql[i]!)) {
        i += 1;
      }
      words.push(sql.slice(wordStart, i).toUpperCase());
      continue;
    }

    i += 1;
  }

  if (words.length > 0 && stmtStart !== null) {
    statements.push({ start: stmtStart, end: sql.length, words });
  }

  return statements;
}

function isTopLevelBegin(words: readonly string[]): boolean {
  if (words[0] !== 'BEGIN') return false;
  if (words.length === 1) return true;
  return words[1] === 'TRANSACTION' || words[1] === 'WORK' || words[1] === 'ISOLATION';
}

function isTopLevelCommit(words: readonly string[]): boolean {
  if (words[0] !== 'COMMIT') return false;
  if (words.length === 1) return true;
  return words[1] === 'TRANSACTION' || words[1] === 'WORK';
}

function assertSupportedTransactionalStatement(version: string, words: readonly string[]): void {
  if (words.includes('CONCURRENTLY')) {
    throw new Error(
      `Migration ${version} contains non-transactional CONCURRENTLY DDL, which is outside the transactional migration runner subset.`
    );
  }

  const head = words[0];
  const pair = `${words[0] ?? ''} ${words[1] ?? ''}`.trim();

  if (
    head === 'VACUUM' ||
    head === 'CLUSTER' ||
    head === 'ROLLBACK' ||
    head === 'SAVEPOINT' ||
    pair === 'ALTER SYSTEM' ||
    pair === 'CREATE DATABASE' ||
    pair === 'DROP DATABASE' ||
    pair === 'DISCARD ALL' ||
    pair === 'START TRANSACTION' ||
    pair === 'PREPARE TRANSACTION' ||
    pair === 'COMMIT PREPARED' ||
    pair === 'ROLLBACK PREPARED' ||
    pair === 'RELEASE SAVEPOINT'
  ) {
    throw new Error(
      `Migration ${version} contains non-transactional SQL statement '${pair || head}', which is unsupported inside atomic transactions.`
    );
  }

  if (pair === 'ALTER TYPE' && words.includes('ADD') && words.includes('VALUE')) {
    throw new Error(
      `Migration ${version} contains non-transactional ALTER TYPE ... ADD VALUE DDL, which is unsupported inside atomic transactions.`
    );
  }
}

/**
 * Validates that a migration adheres to the supported transactional SQL subset:
 * - Zero top-level CONCURRENTLY / VACUUM / ALTER SYSTEM / database-level / ALTER TYPE ADD VALUE statements.
 * - At most one optional leading BEGIN; and one optional trailing COMMIT; with zero mid-file transaction statements.
 */
export function validateAndPrepareTransactionalMigration(
  version: string,
  rawSql: string
): PreparedTransactionalMigration {
  const checksumSha256 = crypto.createHash('sha256').update(rawSql).digest('hex');
  const statements = scanTopLevelStatements(rawSql);
  if (statements.length === 0) {
    throw new Error(`Migration ${version} contains no executable SQL statements.`);
  }

  const removals: Array<{ start: number; end: number }> = [];

  for (let idx = 0; idx < statements.length; idx += 1) {
    const stmt = statements[idx]!;
    assertSupportedTransactionalStatement(version, stmt.words);

    if (isTopLevelBegin(stmt.words)) {
      if (idx !== 0) {
        throw new Error(
          `Migration ${version} contains multiple or mid-file top-level BEGIN statements.`
        );
      }
      removals.push({ start: stmt.start, end: stmt.end });
      continue;
    }

    if (isTopLevelCommit(stmt.words)) {
      if (idx !== statements.length - 1) {
        throw new Error(
          `Migration ${version} contains multiple or mid-file top-level COMMIT statements.`
        );
      }
      removals.push({ start: stmt.start, end: stmt.end });
    }
  }

  // Reconstruct SQL preserving comments/formatting while removing validated leading BEGIN; and trailing COMMIT;
  let body = '';
  let cursor = 0;
  for (const r of removals.sort((a, b) => a.start - b.start)) {
    body += rawSql.slice(cursor, r.start);
    cursor = r.end;
  }
  body += rawSql.slice(cursor);

  const trimmed = body.trim();
  if (!trimmed) {
    throw new Error(`Migration ${version} has no statements inside transaction boundaries.`);
  }

  return {
    version,
    checksumSha256,
    transactionalBody: trimmed,
  };
}
