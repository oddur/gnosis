/**
 * The parser wrapper for Postgres migrations: Postgres's own parser (libpg-query, WebAssembly), split into statements
 * with their lines. Pure apart from the parser it is given, so the worker (src/pg-schema-worker.ts) and the tests load
 * the module their own way.
 *
 * libpg-query reports byte offsets into the UTF-8 text; statements here carry character offsets and 1-based lines.
 * A file that does not parse as a whole is split at top-level semicolons (Postgres's scanner knows the quoting, so a
 * `$$` body keeps its own) and each statement is parsed alone: the ones that fail become parse errors with their line,
 * and the rest still count.
 */

/** A parse tree node: `{ CreateStmt: { … } }`. Absent fields are false, zero or empty (protobuf JSON). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type PgNode = Record<string, any>;

/** The part of libpg-query the wrapper uses. */
export interface PgParser {
  parseSync(sql: string): { stmts?: { stmt?: PgNode; stmt_location?: number; stmt_len?: number }[] };
  scanSync(sql: string): { tokens: { start: number; end: number; text: string }[] };
}

export interface ParsedStatement {
  /** The node type, such as `CreateStmt`. */
  type: string;
  /** The node's fields. */
  node: PgNode;
  /** 1-based line of the statement's first token (after comments). */
  line: number;
  /** Character offsets of the statement in the file. */
  start: number;
  end: number;
  /** The statement's source text, without the trailing semicolon. */
  text: string;
}

export interface ParsedMigration {
  statements: ParsedStatement[];
  errors: { line: number; message: string }[];
}

/** Character offset for each UTF-8 byte offset; identity for ASCII text. */
function byteToChar(text: string): (byte: number) => number {
  const bytes = Buffer.byteLength(text);
  if (bytes === text.length) return (byte) => byte;
  const map = new Uint32Array(bytes + 1);
  let b = 0;
  for (let c = 0; c < text.length; c++) {
    const code = text.codePointAt(c) ?? 0;
    const width = code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
    for (let k = 0; k < width; k++) map[b + k] = c;
    b += width;
    if (code >= 0x10000) c++;
  }
  map[bytes] = text.length;
  return (byte) => map[Math.max(0, Math.min(bytes, byte))];
}

/** Line starts, for 1-based line numbers by character offset. */
function lineIndex(text: string) {
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) starts.push(i + 1);
  return (offset: number) => {
    let lo = 0,
      hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid] <= offset) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  };
}

/** The first offset at or after `from` that is not whitespace or a comment. */
function skipTrivia(text: string, from: number, to: number) {
  let i = from;
  while (i < to) {
    const ch = text[i];
    if (/\s/.test(ch)) i++;
    else if (ch === '-' && text[i + 1] === '-') {
      const nl = text.indexOf('\n', i);
      i = nl < 0 ? to : nl + 1;
    } else if (ch === '/' && text[i + 1] === '*') {
      const close = text.indexOf('*/', i + 2);
      i = close < 0 ? to : close + 2;
    } else break;
  }
  return Math.min(i, to);
}

/** psql meta-commands (`\set`, `\i`) are not SQL: blanked to spaces, so offsets and lines stay. */
const blankMetaCommands = (text: string) => text.replace(/^[ \t]*\\[^\n]*/gm, (line) => ' '.repeat(line.length));

function statementsOf(
  parser: PgParser,
  sql: string,
  base: number,
  blanked: string,
  original: string,
  lineOf: (offset: number) => number
) {
  const result = parser.parseSync(sql);
  const toChar = byteToChar(sql);
  const out: ParsedStatement[] = [];
  for (const raw of result.stmts ?? []) {
    const stmt = raw.stmt;
    if (!stmt) continue;
    const type = Object.keys(stmt)[0];
    const byteStart = raw.stmt_location ?? 0;
    const charStart = toChar(byteStart);
    const charEnd = raw.stmt_len ? toChar(byteStart + raw.stmt_len) : sql.length;
    const start = skipTrivia(blanked, base + charStart, base + charEnd);
    const text = original.slice(start, base + charEnd).replace(/;\s*$/, '');
    out.push({ type, node: stmt[type] as PgNode, line: lineOf(start), start, end: base + charEnd, text });
  }
  return out;
}

/** Splits at top-level semicolons, with Postgres's scanner. Undefined when the text cannot be scanned. */
function splitStatements(parser: PgParser, sql: string): { start: number; end: number }[] | undefined {
  let tokens;
  try {
    tokens = parser.scanSync(sql).tokens;
  } catch {
    return undefined;
  }
  const toChar = byteToChar(sql);
  const pieces: { start: number; end: number }[] = [];
  let start = 0;
  for (const token of tokens) {
    if (token.text !== ';') continue;
    const end = toChar(token.end);
    pieces.push({ start, end });
    start = end;
  }
  if (sql.slice(start).trim()) pieces.push({ start, end: sql.length });
  return pieces;
}

const errorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error)).split('\n')[0];

/** Parses a migration file into statements with their lines. Never throws for bad SQL: that becomes an error entry. */
export function parseMigration(parser: PgParser, text: string): ParsedMigration {
  const sql = blankMetaCommands(text);
  const lineOf = lineIndex(text);
  try {
    return { statements: statementsOf(parser, sql, 0, sql, text, lineOf), errors: [] };
  } catch {
    // Parsed statement by statement below.
  }
  const pieces = splitStatements(parser, sql);
  if (!pieces) return { statements: [], errors: [{ line: 1, message: 'The file could not be read as SQL.' }] };
  const statements: ParsedStatement[] = [];
  const errors: ParsedMigration['errors'] = [];
  for (const piece of pieces) {
    const chunk = sql.slice(piece.start, piece.end);
    if (!chunk.replace(/--[^\n]*|\/\*[\s\S]*?\*\/|;/g, '').trim()) continue;
    try {
      statements.push(...statementsOf(parser, chunk, piece.start, sql, text, lineOf));
    } catch (error) {
      errors.push({ line: lineOf(skipTrivia(sql, piece.start, piece.end)), message: errorMessage(error) });
    }
  }
  return { statements, errors };
}
