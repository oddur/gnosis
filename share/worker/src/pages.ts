import type { Context, Env } from './env';
import { BASE_HEADERS, escapeHtml, sha256Base64 } from './http';
import { checkLinkId, isLive, loadLink } from './links';
import { CONTENT_CLIENT } from './generated/content-client';

/**
 * The two pages a reader sees.
 *
 *   https://gnosis.to/e/<id>#key=…              the shell: a frame and a few lines of script. It holds no content and
 *                                                no key; its only text is the opt-in preview, for link unfurlers.
 *   https://<content origin>/c/<id>             the reader, in a sandboxed frame on another origin (share.gnosis.to). It gets
 *                                                the fragment from the shell by postMessage, fetches the envelope from
 *                                                its own origin, decrypts it, and renders it.
 *
 * The fragment (and so the key) never reaches a server: browsers do not send it, and the shell passes it only to the
 * frame's exact origin.
 */

export const PRIVATE_TITLE = 'Gnosis explanation · private';
const SITE_TITLE = 'Gnosis explanation';

/** The frame's sandbox: scripts and same-origin (its own origin, never the shell's), and links that open new tabs. */
export const READER_SANDBOX = 'allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox';

const SHELL_STYLE =
  'html,body{margin:0;height:100%;background:#fff}@media (prefers-color-scheme:dark){html,body{background:#111}}iframe{display:block;border:0;width:100%;height:100%}';

/**
 * The shell's one script. It answers the frame's `gnosis-ready` with the fragment, sends it again when it changes, and
 * takes section changes and the title back. Messages are checked against the frame's origin and window both ways.
 */
const shellScript = (contentOrigin: string) => `(function(){
var f=document.getElementById('reader'),o=${JSON.stringify(contentOrigin)};
function send(){if(f.contentWindow)f.contentWindow.postMessage({type:'gnosis-fragment',fragment:location.hash},o);}
addEventListener('message',function(e){
if(e.origin!==o||e.source!==f.contentWindow)return;var d=e.data;if(!d||typeof d!=='object')return;
if(d.type==='gnosis-ready')send();
else if(d.type==='gnosis-fragment-update'&&typeof d.fragment==='string'&&d.fragment.length<2048)history.replaceState(null,'','#'+d.fragment.replace(/^#/,''));
else if(d.type==='gnosis-title'&&typeof d.title==='string')document.title=d.title.slice(0,300);
});
addEventListener('hashchange',send);
})();`;

const hashes = new Map<string, Promise<string>>();
const hashOf = (text: string) => {
  let hash = hashes.get(text);
  if (!hash) {
    hash = sha256Base64(text).then((value) => `'sha256-${value}'`);
    hashes.set(text, hash);
  }
  return hash;
};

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

/** The text a link's preview may show: the opted-in title and summary of a live link, and nothing else. */
export async function previewFor(ctx: Context, id: string): Promise<{ title: string; description: string | null }> {
  const link = await loadLink(ctx, id);
  if (!link || !isLive(ctx, link) || link.preview_title === null) return { title: PRIVATE_TITLE, description: null };
  return { title: link.preview_title, description: link.preview_summary };
}

/** GET /e/:id on the shell origin. */
export async function shellPage(ctx: Context, id: string): Promise<Response> {
  checkLinkId(id);
  const contentOrigin = configOrigin(ctx.env.CONTENT_ORIGIN, 'CONTENT_ORIGIN');
  const preview = await previewFor(ctx, id);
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
<title>${title}</title>
<meta property="og:site_name" content="Gnosis">
<meta property="og:type" content="article">
<meta property="og:title" content="${title}">${description}
<meta name="twitter:card" content="summary">
<style>${SHELL_STYLE}</style>
</head>
<body>
<iframe id="reader" title="${escapeHtml(SITE_TITLE)}" src="${escapeHtml(`${contentOrigin}/c/${id}`)}" sandbox="${READER_SANDBOX}" referrerpolicy="no-referrer" allow="clipboard-write"></iframe>
<script>${script}</script>
</body>
</html>
`;
  const csp = [
    "default-src 'none'",
    `script-src ${await hashOf(script)}`,
    `style-src ${await hashOf(SHELL_STYLE)}`,
    `frame-src ${contentOrigin}`,
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join('; ');
  return new Response(html, {
    headers: {
      ...BASE_HEADERS,
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': csp,
      'X-Frame-Options': 'DENY',
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cache-Control': 'no-store',
      'X-Robots-Tag': 'noindex, nofollow',
    },
  });
}

/**
 * ── INTEGRATION POINT: the explanation reader (PR #715) ─────────────────────────────────────────────────────────────
 *
 * PR #715 builds the static reader into a page template (vite.reader.config.ts → explanation-reader.html) with a data
 * slot, `<script>window.GNOSIS_SNAPSHOT=null;</script>`, and a CSP slot, `<!--gnosis-csp-->`. Once it merges:
 *
 *   1. Build the template into this Worker (import it as text, or copy it in at build time in scripts/build-client.mjs).
 *   2. Serve it here in place of PLACEHOLDER_BODY, with the content client (CONTENT_CLIENT) before the reader's script.
 *   3. Give the reader an async entry: the client decrypts first, then calls `window.GNOSIS_READER.render(snapshot)`
 *      (src/client/content.ts `renderSnapshot`). The reader must run `validateExplanationSnapshot` on it, as it does
 *      for an exported file, and sanitize as it renders (lib/snapshot-sanitize.ts).
 *   4. Add the reader's script hashes (and the illustration frames' script, lib/explanation-export-html.ts
 *      `exportPolicy`) to `contentPolicy` below. Keep connect-src as it is: the blob is the only request.
 *   5. Section links: when the section changes, the reader calls `window.GNOSIS_SHARE.updateSection(n)`
 *      (src/client/content.ts). It builds on the fragment of the open that rendered, so the key is kept, and sends
 *      `gnosis-fragment-update` to the shell, which writes `#key=…&s=N` to the address bar.
 *
 * Until then the page decrypts the snapshot and shows its title and a short note: enough to test the whole path.
 */
export const READER_TEMPLATE: string | null = null;

const PLACEHOLDER_STYLE =
  'body{font:15px/1.5 system-ui,sans-serif;margin:0;padding:48px 24px;color:#1a1a1a;background:#fff}main{max-width:640px;margin:0 auto}' +
  'h1{font-size:22px;margin:0 0 8px}p{margin:0 0 12px;color:#555}footer{max-width:640px;margin:48px auto 0;font-size:13px;color:#777}' +
  'textarea{width:100%;min-height:80px;font:inherit}button{font:inherit}' +
  '@media (prefers-color-scheme:dark){body{background:#111;color:#eee}p{color:#aaa}}';

/** The content page's policy. Its only requests are this link's metadata, its blobs, and a report about it. */
export function contentPolicy(env: Env, id: string, scriptHash: string): string {
  const contentOrigin = configOrigin(env.CONTENT_ORIGIN, 'CONTENT_ORIGIN');
  const shellOrigin = configOrigin(env.SHELL_ORIGIN, 'SHELL_ORIGIN');
  return [
    "default-src 'none'",
    `script-src ${scriptHash}`,
    // The reader renders highlighted code and diagrams with inline styles, as the exported file does.
    "style-src 'unsafe-inline'",
    'img-src data:',
    'font-src data:',
    `connect-src ${contentOrigin}/api/links/${id} ${contentOrigin}/api/links/${id}/versions/ ${contentOrigin}/api/report/${id}`,
    "frame-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    `frame-ancestors ${shellOrigin}`,
  ].join('; ');
}

/** GET /c/:id on the content origin: the reader page, framed only by the shell. */
export async function contentPage(ctx: Context, id: string): Promise<Response> {
  checkLinkId(id);
  const shellOrigin = configOrigin(ctx.env.SHELL_ORIGIN, 'SHELL_ORIGIN');
  // oxlint-disable-next-line typescript/no-unsafe-assignment -- src/generated is built by the worker's own scripts; unbuilt, its type is unknown here
  const script = CONTENT_CLIENT;
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>${escapeHtml(SITE_TITLE)}</title>
<style>${PLACEHOLDER_STYLE}</style>
</head>
<body data-link="${escapeHtml(id)}" data-shell="${escapeHtml(shellOrigin)}">
<main id="root" aria-live="polite"><p id="status">Opening the explanation…</p></main>
<footer><details id="report"><summary>Report this link</summary><p>Tell us what is wrong. The report goes to the Gnosis team and does not include the link’s key.</p><textarea id="report-reason" maxlength="2000"></textarea><p><button type="button" id="report-send">Send report</button> <span id="report-status"></span></p></details></footer>
<script>${script}</script>
</body>
</html>
`;
  return new Response(html, {
    headers: {
      ...BASE_HEADERS,
      'Content-Type': 'text/html; charset=utf-8',
      // oxlint-disable-next-line typescript/no-unsafe-argument -- src/generated is built by the worker's own scripts; unbuilt, its type is unknown here
      'Content-Security-Policy': contentPolicy(ctx.env, id, await hashOf(script)),
      'Cache-Control': 'no-store',
      'X-Robots-Tag': 'noindex, nofollow',
    },
  });
}
