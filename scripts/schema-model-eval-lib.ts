import fs from 'node:fs';
import path from 'node:path';
import { verifyExtraction, type ModelExtraction } from '../lib/schema-dialects/model';
import type { SchemaOp } from '../lib/schema-ops';

/**
 * The schema model reader's eval (npm run eval:schema-model, evals/README.md): synthetic migrations in MySQL, SQLite,
 * SQL Server and Postgres with procedures, each with hand-written expected operations. A run scores the operations
 * that pass code verification: precision and recall against the expected ones, by operation, table and subject.
 * Unverified operations are never shown, so they count against recall only, and are reported.
 */
export const SCHEMA_EVAL_DIR = path.resolve(__dirname, '../tests/fixtures/schema-model-eval');

export interface SchemaEvalCase {
  id: string;
  file: string;
  dialect: string;
  /** The expected answer, in the model's wire format: it must pass verification as is. */
  expected: unknown;
}

export const loadSchemaEvalSet = (dir = SCHEMA_EVAL_DIR): (SchemaEvalCase & { sql: string })[] =>
  (JSON.parse(fs.readFileSync(path.join(dir, 'cases.json'), 'utf8')) as SchemaEvalCase[]).map((item) => ({
    ...item,
    sql: fs.readFileSync(path.join(dir, item.file), 'utf8'),
  }));

const last = (key: string) => key.slice(key.lastIndexOf('.') + 1);

/** An operation's identity for scoring: kind, table (without schema) and what it changes. */
export function opKey(op: SchemaOp): string {
  switch (op.op) {
    case 'create-table':
    case 'drop-table':
      return `${op.op}|${last(op.table)}`;
    case 'rename-table':
      return `${op.op}|${last(op.table)}|${last(op.to)}`;
    case 'add-column':
      return `${op.op}|${last(op.table)}|${op.column.name}`;
    case 'drop-column':
    case 'alter-column':
      return `${op.op}|${last(op.table)}|${op.column}`;
    case 'rename-column':
      return `${op.op}|${last(op.table)}|${op.column}|${op.to}`;
    case 'create-index':
      return `${op.op}|${last(op.index.table)}|${op.index.name}`;
    case 'run':
      return `run|${op.operation.kind}`;
    case 'uncertain':
      // Which tables a dynamic statement touches is a judgement: an uncertain operation counts by its line.
      return `uncertain|${op.line}`;
    default:
      return op.op;
  }
}

export interface SchemaEvalScore {
  id: string;
  expected: number;
  /** Verified operations the model returned. */
  verified: number;
  matched: number;
  precision: number;
  recall: number;
  /** Operations the code check dropped: never shown. */
  unverified: number;
  missing: string[];
  extra: string[];
}

export function scoreExtraction(item: SchemaEvalCase & { sql: string }, actual: ModelExtraction): SchemaEvalScore {
  const expected = verifyExtraction(item.file, item.sql, item.expected).ops.ops.map(opKey);
  const got = actual.ops.ops.map(opKey);
  const left = [...expected];
  let matched = 0;
  const extra: string[] = [];
  for (const key of got) {
    const at = left.indexOf(key);
    if (at >= 0) {
      left.splice(at, 1);
      matched++;
    } else extra.push(key);
  }
  return {
    id: item.id,
    expected: expected.length,
    verified: got.length,
    matched,
    precision: got.length ? matched / got.length : 1,
    recall: expected.length ? matched / expected.length : 1,
    unverified: actual.ops.unverified?.length ?? 0,
    missing: left,
    extra,
  };
}

export function formatSchemaEvalReport(scores: readonly (SchemaEvalScore | { id: string; error: string })[]): string {
  const ok = scores.filter((s): s is SchemaEvalScore => 'precision' in s);
  const lines = scores.map((s) =>
    'error' in s
      ? `${s.id}: failed: ${s.error}`
      : `${s.id}: precision ${(s.precision * 100).toFixed(0)}%, recall ${(s.recall * 100).toFixed(0)}% (${s.matched}/${s.expected}), ${s.unverified} unverified dropped${s.missing.length ? `; missing ${s.missing.join(', ')}` : ''}${s.extra.length ? `; extra ${s.extra.join(', ')}` : ''}`
  );
  const sum = (pick: (s: SchemaEvalScore) => number) => ok.reduce((n, s) => n + pick(s), 0);
  if (ok.length)
    lines.push(
      `Overall: precision ${((sum((s) => s.matched) / Math.max(1, sum((s) => s.verified))) * 100).toFixed(0)}%, recall ${((sum((s) => s.matched) / Math.max(1, sum((s) => s.expected))) * 100).toFixed(0)}%, ${sum((s) => s.unverified)} unverified operations dropped (shown: 0).`
    );
  return lines.join('\n');
}
