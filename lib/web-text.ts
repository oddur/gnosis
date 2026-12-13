/**
 * A fetched web page as plain text, for research's `web_fetch` (src/research-web.ts). HTML loses its scripts, styles,
 * comments and tags; block elements become line breaks; entities are decoded. Pure, so the findings check reads the
 * same text the researcher was sent.
 */

const NAMED: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '–',
  mdash: '—',
  hellip: '…',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
  copy: '©',
  reg: '®',
  trade: '™',
  middot: '·',
  bull: '•',
  times: '×',
  larr: '←',
  rarr: '→',
};

export function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,8});/gi, (whole, body: string) => {
    if (body[0] === '#') {
      const code = body[1] === 'x' || body[1] === 'X' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff)
        ? String.fromCodePoint(code)
        : whole;
    }
    return NAMED[body.toLowerCase()] ?? whole;
  });
}

/** Tags that end a line of text. */
const BLOCK = new Set(
  'p div section article main header footer nav aside h1 h2 h3 h4 h5 h6 li ul ol dl dt dd tr table thead tbody blockquote pre figure figcaption br hr details summary'.split(
    ' '
  )
);
/** Elements whose content is never text: dropped up to their closing tag. */
const SKIPPED = new Set('script style noscript template svg iframe object canvas head title'.split(' '));

const nameChar = (code: number) =>
  (code >= 97 && code <= 122) || (code >= 65 && code <= 90) || (code >= 48 && code <= 57) || code === 45;

/**
 * The page's title and text, in one pass from left to right: every search starts where the last one ended, so the
 * time is linear in the page's length whatever its markup (unclosed tags, comments or scripts included). An element
 * or comment that never closes ends the text there. `counter.steps` counts the loop's turns, for tests.
 */
export function htmlText(html: string, counter: { steps: number } = { steps: 0 }): { title: string; text: string } {
  const lowerHtml = html.toLowerCase();
  let out = '';
  // The first <title>, wherever it is (usually inside <head>, which the text leaves out): three searches, each once.
  let title: string | undefined;
  const titleOpen = lowerHtml.indexOf('<title');
  const titleStart = titleOpen < 0 ? -1 : html.indexOf('>', titleOpen);
  const titleEnd = titleStart < 0 ? -1 : lowerHtml.indexOf('</title', titleStart);
  if (titleEnd >= 0) title = html.slice(titleStart + 1, titleEnd);
  let at = 0;
  while (at < html.length) {
    counter.steps++;
    const open = html.indexOf('<', at);
    if (open < 0) {
      out += html.slice(at);
      break;
    }
    out += html.slice(at, open);
    if (html.startsWith('<!--', open)) {
      const close = html.indexOf('-->', open + 4);
      if (close < 0) break;
      out += ' ';
      at = close + 3;
      continue;
    }
    let cursor = open + 1;
    const closing = html[cursor] === '/';
    if (closing) cursor++;
    const nameStart = cursor;
    while (cursor < html.length && cursor - nameStart < 32 && nameChar(html.charCodeAt(cursor))) cursor++;
    const name = lowerHtml.slice(nameStart, cursor);
    if (!name || !/^[a-z]/.test(name)) {
      // Not a tag: a lone `<` is text.
      out += '<';
      at = open + 1;
      continue;
    }
    const end = html.indexOf('>', cursor);
    if (end < 0) break;
    if (!closing && SKIPPED.has(name)) {
      const closeTag = lowerHtml.indexOf(`</${name}`, end + 1);
      if (closeTag < 0) break;
      const closeEnd = html.indexOf('>', closeTag);
      if (closeEnd < 0) break;
      out += ' ';
      at = closeEnd + 1;
      continue;
    }
    if (BLOCK.has(name)) out += '\n';
    at = end + 1;
  }
  return {
    title: decodeEntities(title ?? '')
      .replace(/\s+/g, ' ')
      .trim(),
    text: tidy(decodeEntities(out)),
  };
}

/** Spaces collapsed inside lines, at most one empty line in a row. */
export function tidy(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[ \t\f\v ]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Text as the quote check compares it: lower case, typographic quotes and dashes plain, spaces collapsed. */
export function quoteForm(text: string): string {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[‘’‚′]/g, "'")
    .replace(/[“”„″]/g, '"')
    .replace(/[‐‑‒–—―]/g, '-')
    .replace(/…/g, '...')
    .replace(/\s+/g, ' ')
    .trim();
}

/** The shortest and longest passage a web finding may quote. */
export const QUOTE_MIN_CHARACTERS = 20;
export const QUOTE_MAX_CHARACTERS = 500;

/** Whether `quote` is a passage of `text`, as the quote check compares them. */
export function quotedIn(quote: string, text: string): boolean {
  const wanted = quoteForm(quote);
  return wanted.length >= QUOTE_MIN_CHARACTERS && quoteForm(text).includes(wanted);
}
