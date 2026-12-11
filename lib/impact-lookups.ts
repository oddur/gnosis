import type { ImpactLookupResult, ImpactLookups, ImpactSite } from './impact-map';
import { ResearchToolError, type ResearchCodeTools } from './research-tools';
import type { ReferencesResult, SearchResult } from './research-tools-types';
import type { SyntaxDefinition } from './syntax-scope';

/**
 * The impact map's lookups on a research clone (lib/impact-map.ts `ImpactLookups`): the research tools at the PR's
 * commits, called directly, without a model or a tool budget. Each search covers the whole repository first; when that
 * is too large, the PR's folders, with a note. Enclosing definitions come from tree-sitter on the file's text.
 */
export function cloneImpactLookups(input: {
  tools: Pick<ResearchCodeTools, 'references' | 'tests_for' | 'search'>;
  baseSha: string;
  headSha: string;
  /** A file's text at a commit, or undefined. */
  text?: (rev: string, path: string) => Promise<string | undefined>;
  definitions?: (path: string, text: string) => Promise<SyntaxDefinition[] | undefined>;
}): ImpactLookups {
  const sha = (rev: 'base' | 'head') => (rev === 'base' ? input.baseSha : input.headSha);
  /**
   * The whole repository, else the PR's folders when the tools refuse the whole repository for its size: before any
   * work (an uncharged refusal), or because the symbol is named too often. When the PR's folders are refused for the
   * same reason, the lookup is truncated with nothing listed: the symbol is used widely, not unused. Any other error is
   * the map's to record as a failed lookup. Nothing starts after `signal`.
   */
  const wide = async <T>(
    run: (wholeRepo: boolean) => Promise<T>,
    signal?: AbortSignal
  ): Promise<{ result?: T; narrowed: boolean }> => {
    signal?.throwIfAborted();
    try {
      return { result: await run(true), narrowed: false };
    } catch (error) {
      if (!tooLarge(error)) throw error;
      signal?.throwIfAborted();
      try {
        return { result: await run(false), narrowed: true };
      } catch (narrowError) {
        if (!tooLarge(narrowError)) throw narrowError;
        return { narrowed: true };
      }
    }
  };
  const NARROWED = 'The repository is too large to search whole: some lookups searched only the PR’s folders.';
  const TOO_MANY = 'Some changed symbols are named in too many files to list their uses.';
  const tooMany = (): ImpactLookupResult => ({ sites: [], truncated: true, note: TOO_MANY });
  const fromReferences = (found: ReferencesResult | undefined, narrowed: boolean): ImpactLookupResult =>
    !found
      ? tooMany()
      : {
          sites: found.references.map(
            (match): ImpactSite => ({ path: match.path, line: match.startLine, text: match.text, kind: match.kind })
          ),
          truncated: found.truncated,
          unchecked: found.unchecked.length,
          ...(narrowed ? { note: NARROWED } : found.note ? { note: found.note } : {}),
        };
  const fromSearch = (found: SearchResult | undefined, narrowed: boolean): ImpactLookupResult =>
    !found
      ? tooMany()
      : {
          sites: found.matches.map(
            (match): ImpactSite => ({ path: match.path, line: match.startLine, text: match.text.trim(), kind: 'text' })
          ),
          truncated: found.truncated,
          ...(narrowed ? { note: NARROWED } : {}),
        };
  const texts = new Map<string, Promise<string | undefined>>();
  const definitions = new Map<string, Promise<SyntaxDefinition[] | undefined>>();
  return {
    scope: 'repository',
    async references(name, rev, signal) {
      const { result, narrowed } = await wide(
        (wholeRepo) => input.tools.references({ symbol: name, rev: sha(rev), ...(wholeRepo ? { wholeRepo } : {}) }),
        signal
      );
      return fromReferences(result, narrowed);
    },
    async testsFor(name, signal) {
      signal?.throwIfAborted();
      return fromReferences(await input.tools.tests_for({ symbol: name, rev: input.headSha }), false);
    },
    async search(pattern, rev, signal) {
      const { result, narrowed } = await wide(
        (wholeRepo) => input.tools.search({ pattern, rev: sha(rev), ...(wholeRepo ? { wholeRepo } : {}) }),
        signal
      );
      return fromSearch(result, narrowed);
    },
    ...(input.text && input.definitions
      ? {
          async enclosing(path: string, line: number, rev: 'base' | 'head', signal?: AbortSignal) {
            signal?.throwIfAborted();
            const key = `${rev}\0${path}`;
            let text = texts.get(key);
            if (!text)
              texts.set(
                key,
                (text = (input.text as NonNullable<typeof input.text>)(sha(rev), path).catch(() => undefined))
              );
            const body = await text;
            if (body === undefined) return undefined;
            let found = definitions.get(key);
            if (!found)
              definitions.set(
                key,
                (found = (input.definitions as NonNullable<typeof input.definitions>)(path, body).catch(
                  () => undefined
                ))
              );
            return innermostName(await found, line);
          },
        }
      : {}),
  };
}

/**
 * A refusal for size: the uncharged one before any work, or "too many" matches or files naming the symbol (the
 * research tools' messages). The PR's folders may still fit.
 */
function tooLarge(error: unknown): boolean {
  return (
    error instanceof ResearchToolError &&
    (error.uncharged || /^Too many (matches|files name this symbol)/.test(error.message))
  );
}

/** The innermost definition around a line, as `Owner.name` when another definition holds it, else `name`. */
export function innermostName(definitions: readonly SyntaxDefinition[] | undefined, line: number): string | undefined {
  const around = (definitions ?? [])
    .filter((definition) => definition.kind !== 'key' && definition.start <= line && definition.end >= line)
    .sort((a, b) => a.end - a.start - (b.end - b.start));
  const inner = around[0];
  if (!inner) return undefined;
  const owner = around.find(
    (definition) =>
      definition !== inner &&
      definition.kind !== 'impl' &&
      (definition.start < inner.start || definition.end > inner.end)
  );
  return owner && /^[A-Za-z_$][\w$]*$/.test(owner.name) ? `${owner.name}.${inner.name}` : inner.name;
}
