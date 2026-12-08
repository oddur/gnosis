/**
 * Dynamic SQL in a migration file, found by code for the model reader (lib/schema-dialects/model.ts): what replay
 * cannot know, whatever the model answered. The file is split into statements, and a statement counts when it runs
 * SQL built at run time during the migration: a DO block, an anonymous BEGIN … END block, or a top-level EXEC, EXECUTE
 * or PREPARE. A CREATE FUNCTION or CREATE PROCEDURE body does not run when it is defined: only a call of that routine in
 * the same file counts, at the call. A trigger body runs later, on its table's writes, and never counts.
 *
 * The tables come only from the SQL that runs, when it is a string literal that names them. SQL in a variable, built
 * with format() or concatenation, or a string that names no table, makes the whole state uncertain.
 */

/** One statement that runs dynamic SQL; `tables` undefined: the whole state is uncertain. */
export interface DynamicStatement {
  /** First and last line, 1-based. */
  start: number;
  end: number;
  tables: string[] | undefined;
}

/** A dollar-quote delimiter (`$$`, `$body$`). */
const DOLLAR = /^\$([a-z_][\w]*)?\$/i;

/**
 * The text with the same length and lines: `code` blanks comments and the content of string literals (the quotes
 * stay); `outer` also blanks the content of dollar-quoted bodies, for splitting statements. A dollar quote inside a
 * body is a string. Without dollar quoting (a MySQL file with DELIMITER), `$$` is plain text.
 */
function mask(text: string, dollarQuotes: boolean): { code: string; outer: string } {
  const code = text.split('');
  const outer = text.split('');
  const blank = (target: string[], from: number, to: number) => {
    for (let k = from; k < to; k++) if (target[k] !== '\n') target[k] = ' ';
  };
  /** The open body's delimiter, when inside one. */
  let body: string | undefined;
  let bodyStart = 0;
  let i = 0;
  while (i < text.length) {
    const rest = text.slice(i, i + 2);
    if (rest === '--') {
      const end = text.indexOf('\n', i);
      const stop = end < 0 ? text.length : end;
      blank(code, i, stop);
      blank(outer, i, stop);
      i = stop;
    } else if (rest === '/*') {
      const end = text.indexOf('*/', i + 2);
      const stop = end < 0 ? text.length : end + 2;
      blank(code, i, stop);
      blank(outer, i, stop);
      i = stop;
    } else if (text[i] === "'") {
      let j = i + 1;
      while (j < text.length && !(text[j] === "'" && text[j + 1] !== "'")) j += text[j] === "'" ? 2 : 1;
      blank(code, i + 1, j);
      blank(outer, i + 1, j);
      i = j + 1;
    } else if (dollarQuotes && text[i] === '$' && !/[\w$]/.test(text[i - 1] ?? '') && DOLLAR.test(text.slice(i))) {
      const tag = (DOLLAR.exec(text.slice(i)) as RegExpExecArray)[0];
      if (body === undefined) {
        body = tag;
        bodyStart = i + tag.length;
        i += tag.length;
      } else if (tag === body) {
        blank(outer, bodyStart, i);
        body = undefined;
        i += tag.length;
      } else {
        // A dollar-quoted string inside a body.
        const end = text.indexOf(tag, i + tag.length);
        const stop = end < 0 ? text.length : end;
        blank(code, i + tag.length, stop);
        blank(outer, i + tag.length, stop);
        i = stop + tag.length;
      }
    } else i++;
  }
  if (body !== undefined) blank(outer, bodyStart, text.length);
  return { code: code.join(''), outer: outer.join('') };
}

interface Unit {
  from: number;
  to: number;
}

const ROUTINE_HEAD =
  /^\s*create\s+(?:or\s+(?:replace|alter)\s+)?(?:definer\s*=\s*\S+\s+)?(?:function|procedure|proc|trigger|package(?:\s+body)?)\b/;
const TRANSACTION_BEGIN =
  /^\s*(?:;|$|transaction\b|tran\b|work\b|isolation\b|deferred\b|immediate\b|exclusive\b|distributed\b)/;

/**
 * The file's statements: split at `;` (or the DELIMITER in force) outside strings, bodies and BEGIN … END blocks, and
 * at `GO` and `/` lines. A routine without a dollar-quoted body ends only after its BEGIN … END block closes, so the
 * semicolons inside it do not split it.
 */
function statements(outer: string): Unit[] {
  const lower = outer.toLowerCase();
  const units: Unit[] = [];
  let start = 0;
  let depth = 0;
  let closed = false;
  let delimiter = ';';
  const push = (to: number, next: number) => {
    if (lower.slice(start, to).trim()) units.push({ from: start, to });
    start = next;
    depth = 0;
    closed = false;
  };
  let i = 0;
  while (i < lower.length) {
    if (i === 0 || lower[i - 1] === '\n') {
      const lineEnd = lower.indexOf('\n', i) < 0 ? lower.length : lower.indexOf('\n', i);
      const line = lower.slice(i, lineEnd);
      const delimiterLine = /^\s*delimiter\s+(\S+)\s*$/.exec(line);
      if (/^\s*(?:go|\/)\s*$/.test(line) || delimiterLine) {
        push(i, lineEnd);
        if (delimiterLine) delimiter = delimiterLine[1];
        i = lineEnd;
        continue;
      }
    }
    const word = /^[a-z_][\w$#]*/.exec(lower.slice(i, i + 40));
    if (word && !/[\w$#@]/.test(lower[i - 1] ?? '')) {
      const after = lower.slice(i + word[0].length, i + word[0].length + 40);
      if (word[0] === 'begin' && !TRANSACTION_BEGIN.test(after)) depth++;
      else if (word[0] === 'case') depth++;
      else if (word[0] === 'end' && !/^\s+(?:if|loop|while|repeat|for)\b/.test(after) && depth > 0) {
        depth--;
        if (!depth) closed = true;
      }
      i += word[0].length;
      // An anonymous block ends with its END, with or without a semicolon (T-SQL needs none).
      if (closed && /^\s*begin\b/.test(lower.slice(start, i))) push(i, i);
      continue;
    }
    if (depth === 0 && lower.startsWith(delimiter, i)) {
      const unit = lower.slice(start, i);
      // A routine with a BEGIN … END body (Oracle, MySQL) or none (T-SQL, ended by GO) runs past its own semicolons.
      const routine = ROUTINE_HEAD.test(unit) && delimiter === ';';
      if (
        !routine ||
        closed ||
        (!/\bbegin\b/.test(unit) && /\blanguage\b|\breturns?\b/.test(unit) && !/\b(?:is|as)\s+[a-z_]/.test(unit))
      ) {
        push(i + delimiter.length, i + delimiter.length);
        i = start;
        continue;
      }
    }
    i++;
  }
  push(lower.length, lower.length);
  return units;
}

/** The SQL an execution runs, when it is one string literal; undefined when it is built at run time. */
function literalAt(code: string, text: string, at: number): string | undefined {
  let j = at;
  while (/\s/.test(code[j] ?? '')) j++;
  if (/[ne]/.test(code[j] ?? '') && code[j + 1] === "'") j++;
  let value: string | undefined;
  let close: number;
  if (code[j] === "'") {
    close = code.indexOf("'", j + 1);
    if (close < 0) return undefined;
    value = text.slice(j + 1, close).replace(/''/g, "'");
    close++;
  } else {
    const tag = DOLLAR.exec(code.slice(j))?.[0];
    if (!tag) return undefined;
    const end = code.indexOf(tag, j + tag.length);
    if (end < 0) return undefined;
    value = text.slice(j + tag.length, end);
    close = end + tag.length;
  }
  // A literal joined to anything else is built at run time.
  return /^\s*(?:\|\||\+)/.test(code.slice(close)) ? undefined : value;
}

/**
 * Each execution of SQL built at run time in a piece of code: the SQL when it is a string literal, else undefined.
 * A plain call of a named procedure (`EXEC dbo.archive @days = 30`) and a trigger's `EXECUTE FUNCTION f()` are not
 * executions.
 */
function executions(code: string, text: string): (string | undefined)[] {
  const out: (string | undefined)[] = [];
  const lower = code.toLowerCase();
  const literalAfter = (pattern: RegExp, then?: RegExp) => {
    for (const match of lower.matchAll(pattern)) {
      const at = match.index + match[0].length;
      const value = literalAt(lower, text, at);
      if (value !== undefined && then) {
        // `EXEC('…')`: the literal must be the whole argument.
        const close = lower.indexOf("'", lower.indexOf("'", at) + 1) + 1;
        out.push(then.test(lower.slice(close)) ? value : undefined);
      } else out.push(value);
    }
  };
  literalAfter(/\bexecute\s+immediate\s+/g);
  literalAfter(/\bsp_executesql\s+(?:@stmt\s*=\s*)?/g);
  literalAfter(/\bexec(?:ute)?\s*\(\s*/g, /^\s*\)/);
  literalAfter(/\bprepare\s+[\w@$]+\s+from\s+/g);
  for (const match of lower.matchAll(/\bexecute\s+(?!immediate\b|function\b|procedure\b)/g)) {
    const at = match.index + match[0].length;
    const rest = lower.slice(at);
    if (/^[ne]?'|^\$(?:[a-z_]\w*)?\$/.test(rest)) out.push(literalAt(lower, text, at));
    else if (/^(?:format|concat|concat_ws)\s*\(/.test(rest)) out.push(undefined);
    else if (/^[a-z_][\w$]*\s*(?:\binto\b|\busing\b|\|\|)/.test(rest)) out.push(undefined);
    // PL/pgSQL `EXECUTE q;`: a variable's SQL, inside a dollar-quoted body. T-SQL's `EXECUTE proc;` is a plain call.
    else if (/\$(?:[a-z_]\w*)?\$/.test(lower) && /^[a-z_][\w$]*\s*(?:;|$)/.test(rest)) out.push(undefined);
  }
  // `EXEC @sql` runs a variable's SQL; `EXEC @rc = proc` is a plain call. DBMS_SQL builds its SQL at run time.
  if (/\bexec(?:ute)?\s+@[\w@#$]+(?![\w@#$]|\s*=)/.test(lower) || /\bdbms_sql\s*\./.test(lower)) out.push(undefined);
  return out;
}

const NAME = String.raw`(?:"[^"]+"|\x60[^\x60]+\x60|\[[^\]]+\]|[^\s(;,')]+)`;
const TABLE_TARGET = new RegExp(
  String.raw`\b(?:(?:alter|drop|create(?:\s+(?:unlogged|temp|temporary))?|truncate)\s+table|insert\s+into|delete\s+from|update|create\s+(?:unique\s+)?index\b[^;]*?\bon)\s+(?:if\s+(?:not\s+)?exists\s+)?(?:only\s+)?(${NAME})(\s+set\b)?`,
  'gi'
);
const PART = String.raw`(?:"[^"]+"|\x60[^\x60]+\x60|\[[^\]]+\]|[a-z_#][\w$#]*)`;
const TABLE_NAME = new RegExp(`^${PART}(?:\\.${PART})*$`, 'i');
const keyOf = (name: string) =>
  name
    .trim()
    .replace(/["`[\]]/g, '')
    .toLowerCase();

/** The tables one executed string names; undefined when it names none or leaves a name to run time. */
export function executedTables(sql: string): string[] | undefined {
  const tables = new Set<string>();
  for (const match of sql.matchAll(TABLE_TARGET)) {
    const [whole, name, set] = match;
    // UPDATE is also a word in ON UPDATE and FOR UPDATE: only `UPDATE name SET` names a table.
    const update = /^update\b/i.test(whole);
    if (TABLE_NAME.test(name)) {
      if (!update || set) tables.add(keyOf(name));
    } else if (!update || /^[%@:$]/.test(name)) return undefined;
  }
  return tables.size ? [...tables] : undefined;
}

/** The tables a statement's executions name: undefined (the whole state) unless every one is a literal naming tables. */
function tablesOf(runs: (string | undefined)[]): string[] | undefined {
  const tables: string[] = [];
  for (const sql of runs) {
    const named = sql === undefined ? undefined : executedTables(sql);
    if (!named) return undefined;
    tables.push(...named);
  }
  return [...new Set(tables)];
}

const ROUTINE =
  /^\s*create\s+(?:or\s+(?:replace|alter)\s+)?(?:definer\s*=\s*\S+\s+)?(function|procedure|proc|trigger)\s+((?:(?:"[^"]+"|\x60[^\x60]+\x60|\[[^\]]+\]|[\w$#]+)\.)?(?:"[^"]+"|\x60[^\x60]+\x60|\[[^\]]+\]|[\w$#]+))/i;
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The statements in a migration file that run dynamic SQL while it runs, with their lines and tables. */
export function dynamicStatements(text: string): DynamicStatement[] {
  const { code, outer } = mask(text, !/^\s*delimiter\s+\S+\s*$/im.test(text));
  const units = statements(outer);
  const lineAt = (offset: number) => text.slice(0, offset).split('\n').length;
  const span = (unit: Unit) => {
    const piece = code.slice(unit.from, unit.to);
    const lead = piece.length - piece.trimStart().length;
    const trail = piece.trimEnd().length;
    return { start: lineAt(unit.from + lead), end: lineAt(unit.from + Math.max(lead, trail - 1)) };
  };
  /** Routines defined in the file whose bodies run dynamic SQL, by unquoted name (last part). */
  const routines = new Map<string, { tables: string[] | undefined; unit: Unit }>();
  const runners: { unit: Unit; tables: string[] | undefined }[] = [];
  for (const unit of units) {
    const piece = code.slice(unit.from, unit.to);
    const source = text.slice(unit.from, unit.to);
    const routine = ROUTINE.exec(piece);
    if (routine) {
      if (routine[1].toLowerCase() === 'trigger') continue;
      let runs = executions(piece, source);
      // A body written as one single-quoted string: its SQL is inside the literal.
      const quoted = /\bas\s+'/i.exec(piece);
      if (quoted) {
        const body = literalAt(piece.toLowerCase(), source, quoted.index + quoted[0].length - 1);
        if (body !== undefined) {
          const inner = mask(body, true);
          runs = [...runs, ...executions(inner.code, body)];
        }
      }
      const name = keyOf(routine[2].split('.').at(-1) ?? '');
      if (runs.length && name) routines.set(name, { tables: tablesOf(runs), unit });
      continue;
    }
    const runs = executions(piece, source);
    if (runs.length) runners.push({ unit, tables: tablesOf(runs) });
  }
  // A call of a routine with dynamic SQL runs it here.
  for (const [name, routine] of routines) {
    const call = new RegExp(
      String.raw`\b(?:call|exec|execute|perform)\s+(?:\S+\.)?["\x60[]?${escape(name)}\b|\b${escape(name)}["\x60\]]?\s*\(`,
      'i'
    );
    for (const unit of units) {
      if (unit === routine.unit || ROUTINE.test(code.slice(unit.from, unit.to))) continue;
      if (call.test(code.slice(unit.from, unit.to))) runners.push({ unit, tables: routine.tables });
    }
  }
  return runners.map((runner) => ({ ...span(runner.unit), tables: runner.tables })).sort((a, b) => a.start - b.start);
}

/** Overlapping statements as one; whole-state wins, and a whole-state statement is never narrowed. */
export function mergeDynamic(statements: readonly DynamicStatement[]): DynamicStatement[] {
  const out: DynamicStatement[] = [];
  for (const next of [...statements].sort((a, b) => a.start - b.start || b.end - a.end)) {
    const last = out.at(-1);
    if (last && next.start <= last.end) {
      last.end = Math.max(last.end, next.end);
      last.tables = last.tables && next.tables ? [...new Set([...last.tables, ...next.tables])] : undefined;
    } else out.push({ ...next, tables: next.tables && [...next.tables] });
  }
  return out;
}
