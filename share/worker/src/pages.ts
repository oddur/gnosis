import type { Context } from './env';
import { BASE_HEADERS, sha256Base64 } from './http';
import { checkLinkId, isLive, loadLink } from './links';
import { CONTENT_CLIENT } from './generated/content-client';
import { READER_TEMPLATE } from './generated/reader';
import {
  PRIVATE_TITLE,
  configOrigin,
  contentDocument,
  readerParts,
  shellDocument,
  type ReaderParts,
} from './page-html';

/**
 * The two pages a reader sees, with their headers. Their HTML and policies are in src/page-html.ts.
 *
 * The content page serves the exported file's reader (src/explanation-reader.tsx, built by vite.reader.config.ts),
 * which scripts/build-client.mjs copies in at build time as src/generated/reader.ts. The content client
 * (src/client/content.ts) decrypts the snapshot and hands it to the reader, which checks it as untrusted input and
 * renders it with the same view as an exported file. The reader gets only its own fragment keys, never the key.
 */

export { PRIVATE_TITLE, READER_SANDBOX, configOrigin } from './page-html';

const hashes = new Map<string, Promise<string>>();
const hashOf = (text: string) => {
  let hash = hashes.get(text);
  if (!hash) {
    hash = sha256Base64(text).then((value) => `'sha256-${value}'`);
    hashes.set(text, hash);
  }
  return hash;
};

let reader: ReaderParts | undefined;
// oxlint-disable-next-line typescript/no-unsafe-argument -- src/generated is built by the worker's own scripts; unbuilt, its type is unknown here
const readerOnce = () => (reader ??= readerParts(READER_TEMPLATE));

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
  const { html, csp } = await shellDocument({ id, contentOrigin, preview }, hashOf);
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

/** GET /c/:id on the content origin: the reader page, framed only by the shell. */
export async function contentPage(ctx: Context, id: string): Promise<Response> {
  checkLinkId(id);
  const shellOrigin = configOrigin(ctx.env.SHELL_ORIGIN, 'SHELL_ORIGIN');
  const contentOrigin = configOrigin(ctx.env.CONTENT_ORIGIN, 'CONTENT_ORIGIN');
  const { html, csp } = await contentDocument(
    // oxlint-disable-next-line typescript/no-unsafe-assignment -- src/generated is built by the worker's own scripts; unbuilt, its type is unknown here
    { id, contentOrigin, shellOrigin, client: CONTENT_CLIENT, reader: readerOnce() },
    hashOf
  );
  return new Response(html, {
    headers: {
      ...BASE_HEADERS,
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': csp,
      'Cache-Control': 'no-store',
      'X-Robots-Tag': 'noindex, nofollow',
    },
  });
}
