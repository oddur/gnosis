import { useEffect, useMemo, useRef, useState, type Ref } from 'react';
import { Marker, MARKERS } from './DiffOutline';
import { fileRevisionKey } from '../lib/pr-changes';
import { reviewDiffSource } from '../lib/review-threads';
import {
  foldSymbols,
  sectionFileSymbols,
  sectionSymbols,
  symbolCounts,
  type KnownDefinitions,
  type SectionSymbol,
} from '../lib/section-symbols';
import { syntaxLanguage } from '../lib/syntax-scope';
import { onDefinitions, peekDefinitions } from '../lib/syntax-scope-client';
import { whenSettled } from '../lib/use-syntax-contents';
import type { DiffHunk, FileMetadata, ReviewGuide } from '../lib/types';

/** One file of the section as its code column shows it: every block's hunks, cut to the section's ranges. */
export interface SectionSymbolFile {
  filePath: string;
  hunks: DiffHunk[];
}

/**
 * The definitions the section's files have in the syntax-scope cache, under the keys their diffs parse them under
 * (`${fileRevisionKey}:after|before`, components/ReviewDiff.tsx), so nothing parses twice. The code column mounts
 * near the view; when its parses land, this renders again.
 */
function useSectionDefinitions(review: ReviewGuide | undefined, files: readonly SectionSymbolFile[]) {
  const keys = useMemo(
    () =>
      new Map(
        files.flatMap(({ filePath }) => {
          const source = review ? reviewDiffSource(review, filePath) : undefined;
          if (!source || !syntaxLanguage(source.path)) return [];
          return [[filePath, fileRevisionKey(source.url, source.path, source.baseSha, source.headSha)] as const];
        })
      ),
    [review, files]
  );
  const read = () =>
    new Map<string, KnownDefinitions>(
      [...keys].map(([filePath, key]) => [
        filePath,
        { after: peekDefinitions(`${key}:after`), before: peekDefinitions(`${key}:before`) },
      ])
    );
  const [known, setKnown] = useState(() => ({ keys, value: read() }));
  const current = known.keys === keys ? known.value : read();
  const latest = useRef(current);
  latest.current = current;
  useEffect(() => {
    if (!keys.size) return;
    let cancel = () => {};
    const check = () => {
      const value = read();
      const before = latest.current;
      const changed = [...value].some(
        ([path, sides]) => before.get(path)?.after !== sides.after || before.get(path)?.before !== sides.before
      );
      if (!changed) return;
      cancel();
      // Shown once the reader stops scrolling, as the code column shows its structure.
      cancel = whenSettled(() => setKnown({ keys, value: read() }));
    };
    check();
    const stop = onDefinitions(check);
    return () => {
      stop();
      cancel();
    };
  }, [keys]);
  return current;
}

/**
 * The symbols an Explanation section changes, under its prose: each in the code face, marked added, modified or
 * removed as the file outline marks them, the first few named and the rest behind "+N more". A symbol opens the
 * section's code at it. Nothing shows until its files' definitions are known, and nothing for files without any.
 */
export function SectionSymbols({
  review,
  files,
  fileStatus,
  onGo,
}: {
  review?: ReviewGuide;
  files: readonly SectionSymbolFile[];
  fileStatus: (filePath: string) => FileMetadata['status'] | undefined;
  onGo: (filePath: string, line?: number) => void;
}) {
  const known = useSectionDefinitions(review, files);
  const symbols = useMemo(
    () =>
      sectionSymbols(
        files.flatMap(({ filePath, hunks }) => {
          const sides = known.get(filePath);
          const found = sides && sectionFileSymbols(hunks, fileStatus(filePath), sides);
          return found?.length ? [{ filePath, symbols: found }] : [];
        })
      ),
    [files, known, fileStatus]
  );
  const [open, setOpen] = useState(false);
  const firstRest = useRef<HTMLButtonElement>(null);
  const focusRest = useRef(false);
  useEffect(() => {
    if (open && focusRest.current) firstRest.current?.focus();
    focusRest.current = false;
  }, [open]);
  if (!symbols.length) return null;
  const { shown, rest } = foldSymbols(symbols);
  const item = (symbol: SectionSymbol, ref?: Ref<HTMLButtonElement>) => (
    <li key={symbol.key} className="section-symbol" data-change={symbol.change}>
      <Marker change={symbol.change} />
      <span className="sr-only">{MARKERS[symbol.change].label}</span>
      <button
        ref={ref}
        type="button"
        className="section-symbol-go"
        data-symbol={symbol.name}
        aria-label={`Show ${symbol.spoken}, in ${symbol.filePath}`}
        title={`${MARKERS[symbol.change].label} · ${symbol.filePath}${symbol.line ? `:${symbol.line}` : ''}`}
        onClick={() => onGo(symbol.filePath, symbol.line)}
      >
        <code>{symbol.name}</code>
      </button>
    </li>
  );
  return (
    <section className="section-symbols select-text" aria-label={`Symbols changed: ${symbolCounts(symbols)}`}>
      <span className="section-symbols-label" aria-hidden="true">
        Symbols
      </span>
      <ul className="section-symbols-list">
        {shown.map((symbol) => item(symbol))}
        {open && rest.map((symbol, index) => item(symbol, index === 0 ? firstRest : undefined))}
        {rest.length > 0 && (
          <li className="section-symbol">
            <button
              type="button"
              className="section-symbols-more"
              aria-expanded={open}
              onClick={() => {
                focusRest.current = !open;
                setOpen(!open);
              }}
            >
              {open ? 'Show fewer' : `+${rest.length} more`}
            </button>
          </li>
        )}
      </ul>
    </section>
  );
}
