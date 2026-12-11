/**
 * Comments a tool reads (doctests, fenced examples, Rust doc comments, cgo preambles, JSDoc types): changing one is not
 * comment-only. Its own small module, so diffs in the renderer can apply it too (lib/hunk-tags.ts's Chore rule).
 */

const COMMENT_LINE = /^\s*(\/\/|\/\*|\*|#|--)/;
const JSDOC_TYPES =
  /@(type|typedef|callback|template|satisfies|import|enum|this|extends|augments|implements|overload)\b|@(param|returns?|property|prop|arg|argument)\s*\{/;

/**
 * Whether the comment or docstring holding `line` (from 1) is read by a tool, so changing it is not comment-only: a
 * Python docstring with a doctest (`>>>`), a doc comment with a fenced code example, any Rust doc comment (rustdoc runs
 * its examples, indented ones too), a Go cgo preamble (the comment right above `import "C"`), or a JSDoc type in a
 * JavaScript file.
 */
export function toolReadComment(path: string, text: string | undefined, line: number): boolean {
  if (text === undefined) return true;
  const lines = text.split('\n');
  const at = line - 1;
  if (at < 0 || at >= lines.length) return true;
  if (/\.pyi?$/i.test(path)) {
    let open: number | undefined;
    for (let i = 0; i < lines.length; i++) {
      const quotes = (lines[i].match(/"""|'''/g) ?? []).length;
      if (open === undefined && quotes % 2 === 1) open = i;
      else if (open !== undefined && quotes % 2 === 1) {
        if (open <= at && at <= i && lines.slice(open, i + 1).some((l) => l.includes('>>>'))) return true;
        open = undefined;
      } else if (open === undefined && quotes >= 2 && i === at && lines[i].includes('>>>')) return true;
    }
  }
  let start = at,
    end = at;
  while (start > 0 && COMMENT_LINE.test(lines[start - 1])) start--;
  while (end < lines.length - 1 && COMMENT_LINE.test(lines[end + 1])) end++;
  const block = lines.slice(start, end + 1);
  if (block.some((l) => l.includes('```'))) return true;
  if (/\.rs$/i.test(path) && block.some((l) => /^\s*(\/\/[/!]|\/\*[*!])/.test(l))) return true;
  if (/\.go$/i.test(path)) {
    let next = end + 1;
    while (next < lines.length && !lines[next].trim()) next++;
    if (/^\s*import\s+"C"\s*$/.test(lines[next] ?? '')) return true;
  }
  return /\.(c|m)?jsx?$/i.test(path) && JSDOC_TYPES.test(block.join('\n'));
}

