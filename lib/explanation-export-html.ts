import { FAVICON } from '../icon/brand/favicon';
import { createHash } from 'node:crypto';
import { SVG_ILLUSTRATION_SCRIPT } from './svg-illustration-document';
import type { ExplanationSnapshot } from './explanation-snapshot';
import type { EncryptedExport } from './passphrase-crypto';

/**
 * The exported explanation file. The reader is built once, at build time, into a page template with one data slot
 * (vite.reader.config.ts `readerTemplate`); an export only splices the snapshot's JSON into that slot and adds the page's
 * policy. Nothing is bundled at export time.
 *
 * Main-process only: the policy's hashes use node:crypto.
 */

/** Where the reader finds the snapshot: `window.GNOSIS_SNAPSHOT`. */
export const SNAPSHOT_GLOBAL = 'GNOSIS_SNAPSHOT';
/** The template's data slot, exactly as the build writes it. */
export const SNAPSHOT_SLOT = `<script>window.${SNAPSHOT_GLOBAL}=null;</script>`;
/** Where the policy goes: right after the charset. */
export const POLICY_SLOT = '<!--gnosis-csp-->';

/**
 * JSON that is inert inside a script element: `<`, `>`, `&`, U+2028 and U+2029 become \u escapes, so no `</script`,
 * `<!--` or line separator in code or prose can end the script or change how it parses.
 */
export const scriptJson = (value: unknown) =>
  JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');

/** Script text that cannot end its element early, for the reader's code in the template. */
export const inlineScript = (code: string) => code.replace(/<\/(script)/gi, '<\\/$1').replace(/<!--/g, '<\\!--');
/** Style text that cannot end its element early. */
export const inlineStyle = (css: string) => css.replace(/<\/(style)/gi, '<\\/$1');

/** The template the reader build writes (vite.reader.config.ts): its stylesheet, the data slot, then its script. */
export function readerTemplate(script: string, css: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
${POLICY_SLOT}
<meta name="referrer" content="no-referrer">
<meta name="viewport" content="width=device-width, initial-scale=1">
${FAVICON}
<title>Gnosis explanation</title>
<style>${inlineStyle(css)}</style>
</head>
<body>
<div id="root"></div>
${SNAPSHOT_SLOT}
<script>${inlineScript(script)}</script>
</body>
</html>
`;
}

const sha256 = (text: string) => `'sha256-${createHash('sha256').update(text, 'utf8').digest('base64')}'`;

/** The text of each inline script in a page whose scripts cannot hold `</script` (as `readerTemplate` makes them). */
export const inlineScripts = (html: string) => [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((match) => match[1]);

/**
 * The page's policy: its own inline scripts by hash, and the illustration frames' one script (a sandboxed frame
 * inherits the page's policy), inline styles, data images and fonts, and nothing from the network.
 */
export function exportPolicy(scripts: readonly string[]): string {
  return [
    "default-src 'none'",
    `script-src ${[...new Set([...scripts, SVG_ILLUSTRATION_SCRIPT].map(sha256))].join(' ')}`,
    "style-src 'unsafe-inline'",
    'img-src data:',
    'font-src data:',
    "connect-src 'none'",
    // No framed page loads from anywhere; the illustrations' srcdoc frames are not loads, and still render.
    "frame-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join('; ');
}

/**
 * One self-contained HTML file: the reader's template with the snapshot in its slot and the page's policy. An
 * encrypted file holds the passphrase-sealed record there instead (lib/passphrase-crypto.ts), and the reader asks for
 * the passphrase before it shows anything; the page and its policy are the same.
 */
export function explanationExportHtml(template: string, snapshot: ExplanationSnapshot | EncryptedExport): string {
  const slot = template.indexOf(SNAPSHOT_SLOT);
  const policy = template.indexOf(POLICY_SLOT);
  if (slot < 0 || policy < 0 || policy > slot) throw new Error('The explanation reader is damaged. Reinstall Gnosis to export.');
  const page =
    template.slice(0, slot) + `<script>window.${SNAPSHOT_GLOBAL}=${scriptJson(snapshot)};</script>` + template.slice(slot + SNAPSHOT_SLOT.length);
  const meta = `<meta http-equiv="Content-Security-Policy" content="${exportPolicy(inlineScripts(page))}">`;
  return page.slice(0, policy) + meta + page.slice(policy + POLICY_SLOT.length);
}
