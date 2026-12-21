/**
 * Which SQL dialect a migration folder is written in (the schema diff's dialect boundary, lib/schema-ops.ts). Pure:
 * signals in the SQL, plus hints from repository files the caller read cheaply at the base (docker-compose images,
 * connection URLs in env examples, ORM and migration tool config). The schema view reads a folder with Postgres's parser
 * only when this says Postgres with confidence; anything else goes to the model reader, or shows a quiet line.
 */
import type { DialectGuess } from './schema-diff';

type Dialect = Exclude<DialectGuess['dialect'], 'unknown'>;

interface Signal {
  dialect: Dialect;
  label: string;
  pattern: RegExp;
  /** Strong signals are unique to one engine; weak ones are only typical of it. */
  weight: 1 | 2;
}

/** Signals read from SQL with comments and string literals removed. `$$` bodies stay: they are the signal. */
const SQL_SIGNALS: Signal[] = [
  { dialect: 'postgres', label: '`$$` body', pattern: /\$\$|\$[A-Za-z_]\w*\$/, weight: 2 },
  { dialect: 'postgres', label: '`::` cast', pattern: /\w\s*::\s*[a-z_]/i, weight: 2 },
  { dialect: 'postgres', label: '`SERIAL`', pattern: /\b(?:BIG|SMALL)?SERIAL\b/i, weight: 2 },
  { dialect: 'postgres', label: '`CONCURRENTLY`', pattern: /\bCONCURRENTLY\b/i, weight: 2 },
  { dialect: 'postgres', label: '`CREATE EXTENSION`', pattern: /\bCREATE\s+EXTENSION\b/i, weight: 2 },
  { dialect: 'postgres', label: '`plpgsql`', pattern: /\bplpgsql\b/i, weight: 2 },
  { dialect: 'postgres', label: '`RETURNING`', pattern: /\bRETURNING\b/i, weight: 1 },
  { dialect: 'postgres', label: '`timestamptz`/`jsonb`', pattern: /\b(?:timestamptz|jsonb|bytea|tsvector|inet|cidr)\b/i, weight: 2 },
  { dialect: 'postgres', label: '`GENERATED … AS IDENTITY`', pattern: /\bGENERATED\s+(?:ALWAYS|BY\s+DEFAULT)\s+AS\s+IDENTITY\b/i, weight: 1 },
  { dialect: 'postgres', label: '`ON CONFLICT`', pattern: /\bON\s+CONFLICT\b/i, weight: 2 },
  { dialect: 'postgres', label: '`CREATE TYPE … AS ENUM`', pattern: /\bAS\s+ENUM\s*\(/i, weight: 2 },
  { dialect: 'postgres', label: '`PARTITION OF`', pattern: /\bPARTITION\s+OF\b/i, weight: 2 },
  { dialect: 'mysql', label: 'backtick names', pattern: /`[^`\n]+`/, weight: 2 },
  { dialect: 'mysql', label: '`ENGINE=`', pattern: /\bENGINE\s*=/i, weight: 2 },
  { dialect: 'mysql', label: '`AUTO_INCREMENT`', pattern: /\bAUTO_INCREMENT\b/i, weight: 2 },
  { dialect: 'mysql', label: '`UNSIGNED`', pattern: /\bUNSIGNED\b/i, weight: 2 },
  { dialect: 'mysql', label: '`CHARSET`/`COLLATE=`', pattern: /\bDEFAULT\s+CHARSET\b|\bCOLLATE\s*=/i, weight: 1 },
  { dialect: 'sqlite', label: '`AUTOINCREMENT`', pattern: /\bAUTOINCREMENT\b/i, weight: 2 },
  { dialect: 'sqlite', label: '`PRAGMA`', pattern: /^\s*PRAGMA\b/im, weight: 2 },
  { dialect: 'sqlite', label: '`WITHOUT ROWID`', pattern: /\bWITHOUT\s+ROWID\b/i, weight: 2 },
  { dialect: 'sqlserver', label: '`[bracket]` names', pattern: /\[[A-Za-z_][\w ]*\]\s*(?:\.|\(|\s+(?:NVARCHAR|INT|BIGINT|VARCHAR|BIT|DATETIME2?|UNIQUEIDENTIFIER)\b|,)/i, weight: 2 },
  { dialect: 'sqlserver', label: '`GO` batches', pattern: /^\s*GO\s*$/im, weight: 2 },
  { dialect: 'sqlserver', label: '`NVARCHAR`', pattern: /\bNVARCHAR\b/i, weight: 2 },
  { dialect: 'sqlserver', label: '`IDENTITY(`', pattern: /\bIDENTITY\s*\(/i, weight: 2 },
  { dialect: 'sqlserver', label: '`dbo.`', pattern: /\bdbo\./i, weight: 1 },
];

/** Hints from repository files: docker-compose images, URLs and tool config. Each is worth 3. */
const HINTS: { dialect: Dialect; label: string; pattern: RegExp }[] = [
  { dialect: 'postgres', label: 'postgres image', pattern: /\bimage:\s*["']?(?:[\w./-]*\/)?(?:postgres|postgis|timescale\/timescaledb)[:@\s"']/i },
  { dialect: 'postgres', label: 'postgres URL', pattern: /\b(?:postgres(?:ql)?|jdbc:postgresql):\/\//i },
  { dialect: 'postgres', label: 'postgres config', pattern: /provider\s*=\s*["']postgres(?:ql)?["']|client\s*:\s*["'](?:pg|postgres(?:ql)?)["']|adapter:\s*postgres|"type"\s*:\s*"postgres"|dialect\s*:\s*["']postgres/i },
  { dialect: 'mysql', label: 'mysql image', pattern: /\bimage:\s*["']?(?:[\w./-]*\/)?(?:mysql|mariadb|percona)[:@\s"']/i },
  { dialect: 'mysql', label: 'mysql URL', pattern: /\b(?:mysql|mariadb|jdbc:mysql|jdbc:mariadb):\/\//i },
  { dialect: 'mysql', label: 'mysql config', pattern: /provider\s*=\s*["']mysql["']|client\s*:\s*["']mysql2?["']|adapter:\s*mysql2?|"type"\s*:\s*"(?:mysql|mariadb)"|dialect\s*:\s*["']mysql/i },
  { dialect: 'sqlite', label: 'sqlite config', pattern: /provider\s*=\s*["']sqlite["']|client\s*:\s*["'](?:sqlite3?|better-sqlite3)["']|adapter:\s*sqlite3?|\bsqlite:\/\/|"type"\s*:\s*"sqlite"|\.sqlite3?\b/i },
  { dialect: 'sqlserver', label: 'sql server image', pattern: /\bimage:\s*["']?(?:mcr\.microsoft\.com\/)?(?:mssql\/server|azure-sql-edge)/i },
  { dialect: 'sqlserver', label: 'sql server URL', pattern: /\b(?:sqlserver|mssql|jdbc:sqlserver):\/\/|provider\s*=\s*["']sqlserver["']|client\s*:\s*["']mssql["']/i },
];

/** Repository files worth reading for hints, relative to the repository root and to each folder above the migrations. */
export const HINT_FILES = [
  'docker-compose.yml',
  'docker-compose.yaml',
  'compose.yml',
  'compose.yaml',
  '.env.example',
  '.env.sample',
  'prisma/schema.prisma',
  'knexfile.js',
  'knexfile.ts',
  'flyway.conf',
  'alembic.ini',
  'config/database.yml',
  'ormconfig.json',
];

/** The hint files to try for a migration folder: in the folders above it (nearest first, at most three) and at the root. */
export function hintPaths(folder: string): string[] {
  const parts = folder.split('/').filter(Boolean);
  const dirs: string[] = [];
  for (let depth = parts.length - 1; depth >= Math.max(0, parts.length - 3); depth--) dirs.push(parts.slice(0, depth).join('/'));
  if (!dirs.includes('')) dirs.push('');
  return [...new Set(dirs.flatMap((dir) => HINT_FILES.map((file) => (dir ? `${dir}/${file}` : file))))];
}

/** SQL without comments and single-quoted strings, keeping `$$` markers. */
function stripSql(sql: string): string {
  return sql
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/--[^\n]*/g, ' ')
    .replace(/'(?:[^']|'')*'/g, "''");
}

/**
 * The folder's dialect. Confidence is high when one engine's signals are the only ones and strong, medium when they
 * are the only ones but few, low when engines conflict or nothing says. A repository hint decides between engines
 * whose SQL signals conflict only when the SQL agrees with it more than with any other.
 */
export function detectDialect(input: { sql: readonly string[]; hints?: readonly { path: string; text: string }[] }): DialectGuess {
  const score: Record<Dialect, number> = { postgres: 0, mysql: 0, sqlite: 0, sqlserver: 0 };
  const hint: Record<Dialect, number> = { postgres: 0, mysql: 0, sqlite: 0, sqlserver: 0 };
  const signals: string[] = [];
  const text = input.sql.map(stripSql).join('\n');
  for (const signal of SQL_SIGNALS)
    if (signal.pattern.test(text)) {
      score[signal.dialect] += signal.weight;
      signals.push(`${signal.dialect}: ${signal.label}`);
    }
  for (const file of input.hints ?? [])
    for (const h of HINTS)
      if (h.pattern.test(file.text)) {
        hint[h.dialect] += 3;
        const label = `${h.dialect}: ${h.label} in ${file.path}`;
        if (!signals.includes(label)) signals.push(label);
      }
  const dialects = Object.keys(score) as Dialect[];
  const withSql = dialects.filter((d) => score[d] > 0);
  const total = (d: Dialect) => score[d] + hint[d];
  const best = [...dialects].sort((a, b) => total(b) - total(a))[0];
  if (!total(best)) return { dialect: 'unknown', confidence: 'low', signals };
  const rivals = dialects.filter((d) => d !== best && total(d) > 0);
  const sqlRivals = withSql.filter((d) => d !== best);
  if (!sqlRivals.length) {
    // Only one engine's SQL signals (or none, with a hint).
    if (score[best] >= 3 || (score[best] >= 2 && hint[best]) ) return { dialect: best, confidence: 'high', signals };
    if (score[best] >= 2 || (hint[best] && !rivals.length)) return { dialect: best, confidence: 'medium', signals };
    return { dialect: best, confidence: 'low', signals };
  }
  // Conflicting SQL: a hint can settle it only when the SQL leans the same way.
  const sqlBest = [...withSql].sort((a, b) => score[b] - score[a])[0];
  if (hint[best] && sqlBest === best && score[best] > 2 * Math.max(...sqlRivals.map((d) => score[d])))
    return { dialect: best, confidence: 'medium', signals };
  return { dialect: best, confidence: 'low', signals };
}

/** Whether the schema view may read the folder with Postgres's parser. */
export const confidentPostgres = (guess: DialectGuess) => guess.dialect === 'postgres' && guess.confidence !== 'low';
