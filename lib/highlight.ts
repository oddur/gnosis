import { createHighlighter, type Highlighter, type ShikiTransformer } from 'shiki';
import { CODE_THEMES } from './constants';
import { contentHasDiffMarkers } from './diff-lines';
import type { ReviewGuide } from './types';

/** One highlighter, shared by calls that start before it is built; a failed build isn't kept. */
let highlighterPromise: Promise<Highlighter> | null = null;

function getHighlighter(): Promise<Highlighter> {
  if (!highlighterPromise) {
    const built = createHighlighter({
      themes: CODE_THEMES.map((t) => t.id),
      langs: [
        'typescript',
        'javascript',
        'tsx',
        'jsx',
        'python',
        'go',
        'rust',
        'java',
        'kotlin',
        'csharp',
        'cpp',
        'c',
        'css',
        'scss',
        'html',
        'json',
        'yaml',
        'toml',
        'bash',
        'shell',
        'sql',
        'markdown',
        'diff',
        'swift',
        'ruby',
        'php',
      ],
    });
    highlighterPromise = built;
    void built.catch(() => {
      if (highlighterPromise === built) highlighterPromise = null;
    });
  }
  return highlighterPromise;
}

const SUPPORTED_LANGUAGES = new Set([
  'typescript',
  'javascript',
  'tsx',
  'jsx',
  'python',
  'go',
  'rust',
  'java',
  'kotlin',
  'csharp',
  'cpp',
  'c',
  'css',
  'scss',
  'html',
  'json',
  'yaml',
  'toml',
  'bash',
  'shell',
  'sql',
  'markdown',
  'swift',
  'ruby',
  'php',
]);

/**
 * Render a diff hunk using Shiki with a position-based diff transformer.
 *
 * Instead of appending text annotations (// [!code ++]) which break when the
 * code line contains multi-span comment syntax (e.g. C# XML doc comments),
 * we track the diff type for each line by position and apply classes directly
 * via a custom ShikiTransformer. This works for every language.
 */
export async function renderDiffHunk(
  content: string,
  language: string,
  theme = 'aurora-x',
  hunkHeader?: string
): Promise<string> {
  const highlighter = await getHighlighter();
  const lang = SUPPORTED_LANGUAGES.has(language) ? language : 'text';

  type DiffType = 'add' | 'remove' | 'context';
  const diffTypes: DiffType[] = [];
  const codeLines: string[] = [];

  const hasMarkers = contentHasDiffMarkers(content);

  // When markers are absent, infer diff type from hunk header
  let fallbackType: DiffType = 'context';
  if (!hasMarkers && hunkHeader) {
    const m = hunkHeader.match(/@@ -(\d+)(?:,(\d+))? \+/);
    if (m) {
      const oldStart = parseInt(m[1], 10);
      // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- regex optional group can be undefined at runtime
      const oldCount = m[2] !== undefined ? parseInt(m[2], 10) : 1;
      if (oldStart === 0 && oldCount === 0) fallbackType = 'add';
    }
  }

  for (const line of content.split('\n')) {
    if (line === '') continue;
    if (hasMarkers) {
      const prefix = line[0];
      diffTypes.push(prefix === '+' ? 'add' : prefix === '-' ? 'remove' : 'context');
      codeLines.push(line.slice(1));
    } else {
      diffTypes.push(fallbackType);
      codeLines.push(line);
    }
  }

  // Empty content: return minimal HTML to avoid Shiki producing a single empty line span
  if (codeLines.length === 0) {
    return '<pre class="shiki"><code></code></pre>';
  }

  const hasDiff = diffTypes.some((t) => t !== 'context');

  const diffTransformer: ShikiTransformer = {
    name: 'pr-review-diff',
    pre(node) {
      if (hasDiff) this.addClassToHast(node, 'has-diff');
    },
    line(node, lineNumber) {
      // lineNumber is 1-indexed
      const type = diffTypes[lineNumber - 1];
      if (type === 'add') this.addClassToHast(node, ['diff', 'add']);
      else if (type === 'remove') this.addClassToHast(node, ['diff', 'remove']);
    },
  };

  return highlighter.codeToHtml(codeLines.join('\n'), {
    lang,
    theme,
    // Aurora X's muted comment ink falls below AA on diff backgrounds.
    // Apply at tokenization so unified/split views and saved exports agree.
    colorReplacements: theme === 'aurora-x' ? { '#546e7a': '#91a7b2' } : undefined,
    transformers: [diffTransformer],
  });
}

export function inferLanguage(filePath: string): string {
  const ext = filePath.split('.').pop()?.toLowerCase();
  const map: Record<string, string> = {
    ts: 'typescript',
    tsx: 'tsx',
    js: 'javascript',
    jsx: 'jsx',
    py: 'python',
    go: 'go',
    rs: 'rust',
    java: 'java',
    kt: 'kotlin',
    cs: 'csharp',
    cpp: 'cpp',
    cc: 'cpp',
    cxx: 'cpp',
    c: 'c',
    h: 'c',
    css: 'css',
    scss: 'scss',
    html: 'html',
    htm: 'html',
    json: 'json',
    yaml: 'yaml',
    yml: 'yaml',
    toml: 'toml',
    sh: 'bash',
    bash: 'bash',
    sql: 'sql',
    md: 'markdown',
    swift: 'swift',
    rb: 'ruby',
    php: 'php',
  };
  return map[ext ?? ''] ?? 'text';
}

/** Each theme's `<pre>` shell, rendered once: every hunk in that theme carries the same one. */
const themeShells = new Map<string, Promise<string>>();

/**
 * The `<pre>` Shiki writes for `theme` (its `shiki <theme>` class and its background and foreground style), around
 * empty code. That is all readers take from a hunk's `renderedHtml` (components/shared-diff-utils.tsx
 * `extractShikiStyles`): the code itself is highlighted in the renderer. Rendering it once per theme rather than every
 * hunk keeps opening a large review off the main process's clock (a 17 s beachball on v0.43.0-beta.13).
 */
export function codeThemeShell(theme: string): Promise<string> {
  let shell = themeShells.get(theme);
  if (!shell) {
    shell = (async () => {
      const highlighter = await getHighlighter();
      // Same theme options as renderDiffHunk, so the `<pre>` is the one a full render writes.
      const html = highlighter.codeToHtml(' ', {
        lang: 'text',
        theme,
        colorReplacements: theme === 'aurora-x' ? { '#546e7a': '#91a7b2' } : undefined,
      });
      const open = /<pre\b[^>]*>/.exec(html)?.[0];
      if (!open) throw new Error(`Shiki wrote no <pre> for ${theme}`);
      return `${open}<code></code></pre>`;
    })();
    // A failed render isn't kept: the next load tries again.
    void shell.catch(() => themeShells.delete(theme));
    themeShells.set(theme, shell);
  }
  return shell;
}

/**
 * Stamps every hunk of a review with the code theme's `<pre>` shell (`codeThemeShell`): one Shiki render per theme,
 * however many hunks. When the shell can't be rendered, hunks keep the HTML they had; readers fall back to the default
 * theme, as for a hunk with none.
 */
export async function applyCodeTheme(
  review: ReviewGuide,
  theme: string,
  shell: (theme: string) => Promise<string> = codeThemeShell
): Promise<void> {
  let html: string;
  try {
    html = await shell(theme);
  } catch (err) {
    console.warn(`[highlight] Failed to render the ${theme} theme:`, err);
    return;
  }
  for (const slide of review.slides) {
    for (const hunk of slide.diffHunks) hunk.renderedHtml = html;
  }
}
