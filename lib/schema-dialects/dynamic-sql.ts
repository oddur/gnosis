/**
 * Dynamic SQL in a migration file, found by code for the model reader (lib/schema-dialects/model.ts), whatever the
 * model answered. The rule is coarse and fails closed: it reads the whole file with only comments removed, strings
 * included, and the first dynamic-SQL marker makes the whole state uncertain from its line on. It names no tables and
 * resolves no routines, so a routine that is defined and never called still counts. Splitting statements across
 * dialects (triggers, escapes, END CASE, bare calls) is a parser's job, and a wrong split would hide dynamic SQL.
 */

/**
 * The markers, on lower-case text: SQL run from a string or a variable, or SQL text written in a string to be run.
 * A trigger's `EXECUTE FUNCTION`/`EXECUTE PROCEDURE` is removed before they are read.
 */
const MARKERS = [
  /\bexecute\s+immediate\b/,
  /\bsp_executesql\b/,
  /\bexec(?:ute)?\s*\(/,
  // `EXEC @sql` runs a variable's SQL; `EXEC @rc = proc` is a plain call.
  /\bexec(?:ute)?\s+@[\w@#$]+(?![\w@#$]|\s*=)/,
  /\bprepare\s+\S+\s+from\b/,
  /\bexecute\s+[\w$@"]+\s+using\b/,
  /\bexecute\s+(?:format|concat|concat_ws)\s*\(/,
  /\bexecute\s+(?:[en]?'|\$[a-z_]*\$)/,
  /\bexecute\s+[\w$."]+\s*\|\|/,
  /\bdbms_sql\s*\./,
  // SQL text in a string, built to be run (`@sql = N'ALTER TABLE …'`, `q := 'DROP TABLE …'`).
  /[en]?'\s*(?:alter|create|drop|truncate)\s+(?:table|index|unique|view|schema|type|sequence|column)\b/,
];
/** PL/pgSQL's `EXECUTE q;` runs a variable's SQL; only in a file with dollar-quoted bodies (T-SQL's is a plain call). */
const PLPGSQL_EXECUTE = /\bexecute\s+[a-z_][\w$]*\s*(?:;|\binto\b)/;
const DOLLAR_BODY = /\$[a-z_]*\$/;
const TRIGGER_EXECUTE = /\bexecute\s+(?:function|procedure)\b/g;

/** The text with comments blanked (`--`, `/* *\/`, and MySQL's `#`), lines kept; strings are skipped, not blanked. */
function withoutComments(text: string): string {
  const out = text.split('');
  const blank = (from: number, to: number) => {
    for (let k = from; k < to; k++) if (out[k] !== '\n') out[k] = ' ';
  };
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === "'") {
      // Both '' and backslash escapes (MySQL, E'…') stay inside the string.
      let j = i + 1;
      while (j < text.length && text[j] !== "'") j += text[j] === '\\' ? 2 : 1;
      while (text[j + 1] === "'") {
        j += 2;
        while (j < text.length && text[j] !== "'") j += text[j] === '\\' ? 2 : 1;
      }
      i = j + 1;
    } else if (text.startsWith('--', i) || (ch === '#' && /^#(?:\s|$)/.test(text.slice(i, i + 2)))) {
      const end = text.indexOf('\n', i);
      const stop = end < 0 ? text.length : end;
      blank(i, stop);
      i = stop;
    } else if (text.startsWith('/*', i)) {
      const end = text.indexOf('*/', i + 2);
      const stop = end < 0 ? text.length : end + 2;
      blank(i, stop);
      i = stop;
    } else i++;
  }
  return out.join('');
}

/** The line (1-based) of the file's first dynamic-SQL marker, or undefined when it has none. */
export function firstDynamicLine(text: string): number | undefined {
  const code = withoutComments(text)
    .toLowerCase()
    .replace(TRIGGER_EXECUTE, (match) => ' '.repeat(match.length));
  const patterns = DOLLAR_BODY.test(code) ? [...MARKERS, PLPGSQL_EXECUTE] : MARKERS;
  let first: number | undefined;
  for (const pattern of patterns) {
    const at = pattern.exec(code)?.index;
    if (at !== undefined && (first === undefined || at < first)) first = at;
  }
  return first === undefined ? undefined : text.slice(0, first).split('\n').length;
}
