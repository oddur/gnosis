import { FileDiff } from '@pierre/diffs';
import { flattenLine, type Hast } from './token-gradient';
import { paintLines, TOKEN_MARKS } from './token-marks-paint';
import type { TokenMarks } from './token-diff';

export { FLAT_TOKENS, FLAT_TOKEN_CSS } from './token-gradient';

type Rendered = Partial<Record<'unifiedContentAST' | 'deletionsContentAST' | 'additionsContentAST', Hast[]>>;
const prototype = FileDiff.prototype as unknown as {
  options: Record<string, unknown>;
  applyHunksToDOM(pre: HTMLElement, result: Rendered): void;
};
/**
 * Pierre writes a diff's lines in `applyHunksToDOM`. Diffs with `TOKEN_MARKS` in their options get their changed tokens
 * marked (lib/token-marks-paint.ts), and diffs with `FLAT_TOKENS` one text node per line (lib/token-gradient.ts); the
 * lines are changed before Pierre writes them, so this adds no DOM work.
 */
// oxlint-disable-next-line typescript/unbound-method -- called with .call(this) below
const apply = prototype.applyHunksToDOM;
if (typeof apply === 'function')
  prototype.applyHunksToDOM = function (pre, result) {
    // Token marks first (lib/token-marks-paint.ts): a marked line keeps its token spans, and the flattening leaves it.
    if (TOKEN_MARKS in this.options) {
      const marks = this.options[TOKEN_MARKS] as TokenMarks | undefined;
      for (const lines of [result.unifiedContentAST, result.deletionsContentAST, result.additionsContentAST]) paintLines(lines, marks);
    }
    if (this.options.gnosisFlatTokens && this.options.overflow !== 'wrap')
      for (const lines of [result.unifiedContentAST, result.deletionsContentAST, result.additionsContentAST])
        if (lines) for (let i = 0; i < lines.length; i++) flattenLine(lines[i]);
    apply.call(this, pre, result);
  };
