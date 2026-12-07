import createDOMPurify, { type Config, type WindowLike } from 'dompurify';
import { hasHiddenCharacters, showHiddenCharacters } from './visible-characters';

/**
 * Sanitizing for an explanation snapshot's markup (lib/explanation-snapshot.ts), run by the reader right before it
 * inserts a string. A snapshot is untrusted: whoever made the file could have put anything in it. The page's CSP is a
 * second wall, not the first.
 *
 * - Diagram SVG (Mermaid, D2): SVG and the HTML Mermaid puts in node labels; styles stay (the drawing's colours), and
 *   only in-page references (`#id`) or bundled data images may be linked.
 * - Diff HTML (Pierre's pre-rendered hunks): `pre`, `code`, `div` and `span` only, with `style` and `data-*`
 *   attributes and nothing else.
 */
export interface SnapshotSanitizer {
  svg(markup: string): string;
  diff(markup: string): string;
}

const DIFF_CONFIG: Config = {
  ALLOWED_TAGS: ['pre', 'code', 'div', 'span'],
  ALLOWED_ATTR: ['style'],
  ALLOW_DATA_ATTR: true,
  ALLOW_ARIA_ATTR: false,
  RETURN_TRUSTED_TYPE: false,
};

const SVG_CONFIG: Config = {
  USE_PROFILES: { svg: true, svgFilters: true, html: true },
  // Mermaid draws its labels as HTML in foreignObject, and themes the drawing with a <style> element.
  ADD_TAGS: ['foreignObject', 'style'],
  FORBID_TAGS: ['script', 'a', 'animate', 'set', 'animateMotion', 'animateTransform', 'iframe', 'object', 'embed', 'img', 'form', 'input', 'button', 'textarea', 'link', 'meta', 'base'],
  FORBID_ATTR: ['action', 'formaction', 'srcset', 'ping'],
  HTML_INTEGRATION_POINTS: { foreignobject: true },
  RETURN_TRUSTED_TYPE: false,
};

/** In-page references and bundled data images only. */
const SAFE_HREF = /^(?:#|data:image\/(?:png|gif|jpeg|webp);)/i;
/** A url() to anything but an in-page reference or data. */
const REMOTE_URL = /url\(\s*(?!['"]?(?:#|data:))/i;

export function createSnapshotSanitizer(window: WindowLike): SnapshotSanitizer {
  const purify = createDOMPurify(window);
  purify.addHook('uponSanitizeAttribute', (_node, data) => {
    const name = data.attrName.toLowerCase();
    if ((name === 'href' || name === 'xlink:href') && !SAFE_HREF.test(data.attrValue.trim())) data.keepAttr = false;
    if (name === 'style' && (REMOTE_URL.test(data.attrValue) || /expression\(|@import/i.test(data.attrValue))) data.keepAttr = false;
  });
  purify.addHook('uponSanitizeElement', (node, data) => {
    // A <style> inside a drawing may restyle the drawing; never load anything.
    if (data.tagName === 'style' && node.textContent && (REMOTE_URL.test(node.textContent) || /@import/i.test(node.textContent)))
      node.textContent = node.textContent.replace(/@import[^;]*;?/gi, '').replace(/url\(\s*(?!['"]?(?:#|data:))[^)]*\)/gi, 'none');
  });
  let marking = false;
  // In code, bidi controls and invisible characters show as markers (lib/visible-characters.ts).
  purify.addHook('uponSanitizeElement', (node) => {
    if (marking && node.nodeType === 3 && node.textContent && hasHiddenCharacters(node.textContent))
      node.textContent = showHiddenCharacters(node.textContent);
  });
  return {
    svg: (markup) => purify.sanitize(markup, SVG_CONFIG),
    diff: (markup) => {
      marking = true;
      try {
        return purify.sanitize(markup, DIFF_CONFIG);
      } finally {
        marking = false;
      }
    },
  };
}

let shared: SnapshotSanitizer | undefined;
/** The page's sanitizer. */
export const snapshotSanitizer = () => (shared ??= createSnapshotSanitizer(window));
