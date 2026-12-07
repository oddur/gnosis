/**
 * The app's stylesheet without the rules for screens a page never shows (vite.reader.config.ts): a rule goes only when
 * every one of its selectors starts with a class of such a screen, so whatever stays keeps its order and specificity.
 * At-rule blocks (@media, @supports, @container, @layer) are pruned inside and dropped when they end up empty. Comments
 * go; strings and everything else stay as written.
 */
export function pruneCss(css: string, drop: RegExp): string {
  let out = '';
  let i = 0;
  const n = css.length;
  const skipString = (j: number) => {
    const quote = css[j];
    for (j++; j < n && css[j] !== quote; j++) if (css[j] === '\\') j++;
    return j + 1;
  };
  /** The index just past the comment that opens at `start`; the end of the sheet when it never closes. */
  const commentEnd = (start: number) => {
    const close = css.indexOf('*/', start + 2);
    return close < 0 ? n : close + 2;
  };
  /** The index just past the block that opens at `open`. */
  const blockEnd = (open: number) => {
    let depth = 0;
    for (let j = open; j < n; j++) {
      const c = css[j];
      if (c === '"' || c === "'") j = skipString(j) - 1;
      else if (c === '/' && css[j + 1] === '*') j = commentEnd(j) - 1;
      else if (c === '{') depth++;
      else if (c === '}' && --depth === 0) return j + 1;
    }
    return n;
  };
  while (i < n) {
    if (css.startsWith('/*', i)) {
      i = commentEnd(i);
      continue;
    }
    // The next statement: up to `;` (an at-rule without a block) or to its `{`. Comments are skipped first: an
    // apostrophe in one is not a string.
    let j = i;
    while (j < n && css[j] !== '{' && css[j] !== ';' && css[j] !== '}') {
      if (css.startsWith('/*', j)) j = commentEnd(j);
      else if (css[j] === '"' || css[j] === "'") j = skipString(j);
      else j++;
    }
    if (j >= n || css[j] === '}') {
      // The end of the sheet, or of its block; a comment that never closes goes with the rest of the sheet.
      out += j >= n ? css.slice(i).replace(/\/\*[\s\S]*$/, '') : css.slice(i, j + 1);
      i = j + 1;
      continue;
    }
    const head = css.slice(i, j).replace(/\/\*[\s\S]*?\*\//g, '').trim();
    if (css[j] === ';') {
      out += css.slice(i, j + 1);
      i = j + 1;
      continue;
    }
    const end = blockEnd(j);
    if (/^@(?:media|supports|container|layer)\b/.test(head)) {
      const inner = pruneCss(css.slice(j + 1, end - 1), drop);
      if (inner.trim()) out += `${head}{${inner}}`;
    } else if (head.startsWith('@') || !selectors(head).every((selector) => drop.test(selector))) {
      out += css.slice(i, end);
    }
    i = end;
  }
  return out;
}

/** A selector list split at its top-level commas, each without a leading theme scope (`.dark `, `:root `). */
function selectors(list: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let k = 0; k < list.length; k++) {
    if (list[k] === '(' || list[k] === '[') depth++;
    else if (list[k] === ')' || list[k] === ']') depth--;
    else if (list[k] === ',' && depth === 0) {
      parts.push(list.slice(start, k));
      start = k + 1;
    }
  }
  parts.push(list.slice(start));
  return parts.map((part) => part.trim().replace(/^(?:html|:root|\.dark|:is\(\.dark \*\))\s+/, ''));
}
