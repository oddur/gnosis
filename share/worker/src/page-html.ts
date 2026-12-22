import { FAVICON } from '../../../icon/brand/favicon';
import { SVG_ILLUSTRATION_SCRIPT } from '../../../lib/svg-illustration-document';
import { escapeHtml } from './http';

/**
 * The two pages' HTML and policies, as pure functions of their inputs, so the app's browser check of the reader
 * (tests/explanation-export-browser.ts) serves exactly what the Worker serves. src/pages.ts adds the link lookups,
 * the built scripts and the headers.
 *
 *   https://gnosis.to/e/<id>#key=…              the shell: a frame, a footer line that links to gnosis.to, and a few
 *                                                lines of script. It holds no content and no key; its only other text
 *                                                is the opt-in preview, for link unfurlers.
 *   https://<content origin>/c/<id>             the reader, in a sandboxed frame on another origin (share.gnosis.to). It gets the
 *                                                fragment from the shell by postMessage, fetches the envelope from its
 *                                                own origin, decrypts it, and renders it with the exported file's reader.
 *
 * The fragment (and so the key) never reaches a server: browsers do not send it, and the shell passes it only to the
 * frame's exact origin.
 */

export const PRIVATE_TITLE = 'Gnosis explanation · private';
export const SITE_TITLE = 'Gnosis explanation';

/** The frame's sandbox: scripts and same-origin (its own origin, never the shell's), and links that open new tabs. */
export const READER_SANDBOX = 'allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox';

/** `'sha256-…'` of a script or style's text. */
export type SourceHash = (text: string) => Promise<string>;

/**
 * The frame fills the page above one quiet line that says what made the explanation and links to gnosis.to. The line
 * is on the shell, outside the frame, so the reader and its key never see it.
 */
const SHELL_STYLE =
  'html,body{margin:0;height:100%;background:#f3f3f4}body{display:flex;flex-direction:column}' +
  'iframe{display:block;border:0;width:100%;flex:1 1 auto;min-height:0}' +
  '.made{flex:none;margin:0;padding:6px 16px;border-top:1px solid #dedee1;font:12px/1.5 system-ui,sans-serif;text-align:center}' +
  '.made a{color:#606067;text-decoration:none}.made a:hover,.made a:focus-visible{text-decoration:underline}' +
  '@media (prefers-color-scheme:dark){html,body{background:#141416}.made{border-color:#303034}.made a{color:#aaaab1}}';

/** The shell's footer line (SHELL_STYLE). */
export const MADE_WITH = 'Explained with Gnosis, a free, open-source desktop app for code review · gnosis.to';

/**
 * The shell's one script. It answers the frame's `gnosis-ready` with the fragment, sends it again when it changes, and
 * takes section changes and the title back, and opens this page at another place in a new tab (a section link opened
 * with a modifier) on the same path only. Messages are checked against the frame's origin and window both ways.
 */
const shellScript = (contentOrigin: string) => `(function(){
var f=document.getElementById('reader'),o=${JSON.stringify(contentOrigin)};
function send(){if(f.contentWindow)f.contentWindow.postMessage({type:'gnosis-fragment',fragment:location.hash},o);}
addEventListener('message',function(e){
if(e.origin!==o||e.source!==f.contentWindow)return;var d=e.data;if(!d||typeof d!=='object')return;
if(d.type==='gnosis-ready')send();
else if(d.type==='gnosis-fragment-update'&&typeof d.fragment==='string'&&d.fragment.length<2048)history.replaceState(null,'','#'+d.fragment.replace(/^#/,''));
else if(d.type==='gnosis-title'&&typeof d.title==='string')document.title=d.title.slice(0,300);
else if(d.type==='gnosis-open'&&typeof d.fragment==='string'&&d.fragment.length<2048)open(location.pathname+'#'+d.fragment.replace(/^#/,''),'_blank','noopener,noreferrer');
});
addEventListener('hashchange',send);
})();`;

/** An origin from config: scheme, host and port only. A bad value fails closed rather than widening a policy. */
export function configOrigin(value: string, name: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${name} is not a URL.`);
  }
  if (url.origin === 'null' || url.origin !== value.replace(/\/+$/, ''))
    throw new Error(`${name} must be an origin like https://example.com.`);
  return url.origin;
}

/** The shell page and its policy. */
export async function shellDocument(
  input: { id: string; contentOrigin: string; preview: { title: string; description: string | null } },
  hash: SourceHash
): Promise<{ html: string; csp: string }> {
  const { id, contentOrigin, preview } = input;
  const script = shellScript(contentOrigin);
  const title = escapeHtml(preview.title);
  const description =
    preview.description === null
      ? ''
      : `\n<meta property="og:description" content="${escapeHtml(preview.description)}">`;
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
${FAVICON}
<title>${title}</title>
<meta property="og:site_name" content="Gnosis">
<meta property="og:type" content="article">
<meta property="og:title" content="${title}">${description}
<meta name="twitter:card" content="summary">
<style>${SHELL_STYLE}</style>
</head>
<body>
<iframe id="reader" title="${escapeHtml(SITE_TITLE)}" src="${escapeHtml(`${contentOrigin}/c/${id}`)}" sandbox="${READER_SANDBOX}" referrerpolicy="no-referrer" allow="clipboard-write"></iframe>
<footer class="made"><a href="https://gnosis.to">${escapeHtml(MADE_WITH)}</a></footer>
<script>${script}</script>
</body>
</html>
`;
  const csp = [
    "default-src 'none'",
    `script-src ${await hash(script)}`,
    `style-src ${await hash(SHELL_STYLE)}`,
    'img-src data:',
    `frame-src ${contentOrigin}`,
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join('; ');
  return { html, csp };
}

/** The reader's built script and stylesheet (vite.reader.config.ts). */
export interface ReaderParts {
  script: string;
  style: string;
}

/**
 * The script and stylesheet out of the reader's page template (lib/explanation-export-html.ts `readerTemplate`): its
 * one `<style>` and its last `<script>`, after the data slot. Throws on a template of another shape, so the Worker
 * never serves a page without its reader.
 */
export function readerParts(template: string): ReaderParts {
  const style = /<style>([\s\S]*?)<\/style>/.exec(template)?.[1];
  const scripts = [...template.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((match) => match[1]);
  const script = scripts.at(-1);
  if (style === undefined || scripts.length < 2 || !script || script.includes('GNOSIS_SNAPSHOT=null'))
    throw new Error('The explanation reader template is damaged.');
  return { script, style };
}

/** The page's own rules on top of the reader's stylesheet: the first message and the report form. Tokens only. */
const CONTENT_STYLE =
  'html,body{background:var(--background);color:var(--foreground)}' +
  '.share-report{max-width:40rem;margin:48px auto;padding:0 24px 48px;font-size:var(--type-caption);color:var(--muted-foreground)}' +
  '.share-report summary{cursor:pointer}.share-report p{margin:8px 0}' +
  '.share-report textarea{width:100%;min-height:80px;font:inherit;color:var(--foreground);background:var(--card);border:1px solid var(--border);border-radius:var(--radius-md);padding:8px}' +
  '.share-report button{font:inherit;color:var(--foreground);background:var(--card);border:1px solid var(--border);border-radius:var(--radius-md);padding:4px 12px;cursor:pointer}' +
  // On a wide screen the reader is one screen that scrolls inside: the report bar takes its own line below it, and
  // opens upward over the reader, so the page itself never scrolls (J and K would scroll the header away).
  '@media screen and (min-width:851px){' +
  '.snapshot-reader{height:calc(100dvh - 36px)}' +
  '.share-report{box-sizing:border-box;position:relative;height:36px;max-width:none;margin:0;padding:8px 24px;border-top:1px solid var(--border)}' +
  '.share-report details[open]{position:absolute;left:0;right:0;bottom:0;padding:8px 24px 16px;background:var(--background);border-top:1px solid var(--border)}' +
  '.share-report details[open]>*{max-width:40rem}}';

/**
 * The content page's policy. Its only requests are this link's metadata, its blobs, and a report about it. Scripts:
 * its own two, by hash, and the illustration frames' one (a srcdoc frame inherits the page's policy), as in an
 * exported file (lib/explanation-export-html.ts `exportPolicy`).
 */
export function contentPolicy(
  origins: { content: string; shell: string },
  id: string,
  scriptHashes: readonly string[]
): string {
  return [
    "default-src 'none'",
    `script-src ${[...new Set(scriptHashes)].join(' ')}`,
    // The reader renders highlighted code and diagrams with inline styles, as the exported file does.
    "style-src 'unsafe-inline'",
    'img-src data:',
    'font-src data:',
    `connect-src ${origins.content}/api/links/${id} ${origins.content}/api/links/${id}/versions/ ${origins.content}/api/report/${id}`,
    // The illustrations' srcdoc frames are not loads, and still render.
    "frame-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    `frame-ancestors ${origins.shell}`,
  ].join('; ');
}

/**
 * The content page and its policy: the reader's stylesheet, a first message, the report form, then the reader
 * (src/explanation-reader.tsx, which sees `data-link` and waits for the client instead of reading an inlined snapshot)
 * and the content client (src/client/content.ts). The reader comes first: the parser may run the client's fetches
 * before it reaches a later script, so the reader must be registered before the client starts.
 */
export async function contentDocument(
  input: { id: string; contentOrigin: string; shellOrigin: string; client: string; reader: ReaderParts },
  hash: SourceHash
): Promise<{ html: string; csp: string }> {
  const { id, contentOrigin, shellOrigin, client, reader } = input;
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="referrer" content="no-referrer">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
${FAVICON}
<title>${escapeHtml(SITE_TITLE)}</title>
<style>${reader.style}</style>
<style>${CONTENT_STYLE}</style>
</head>
<body data-link="${escapeHtml(id)}" data-shell="${escapeHtml(shellOrigin)}">
<div id="root"><div class="snapshot-error" role="status"><p id="status">Opening the explanation…</p></div></div>
<footer class="share-report"><details id="report"><summary>Report this link</summary><p>Tell us what is wrong. The report goes to the Gnosis team and does not include the link’s key.</p><textarea id="report-reason" maxlength="2000" aria-label="What is wrong"></textarea><p><button type="button" id="report-send">Send report</button> <span id="report-status" role="status"></span></p></details></footer>
<script>${reader.script}</script>
<script>${client}</script>
</body>
</html>
`;
  const hashes = await Promise.all([reader.script, client, SVG_ILLUSTRATION_SCRIPT].map(hash));
  return { html, csp: contentPolicy({ content: contentOrigin, shell: shellOrigin }, id, hashes) };
}
