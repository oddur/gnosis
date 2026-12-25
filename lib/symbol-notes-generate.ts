import type { AnchorDrop } from './anchor-checks';
import { parseModelJson } from './json-repair';
import { unsupportedSchemaFlag, type GenerateOptions } from './provider';
import {
  parseSymbolNotes,
  reuseSymbolNotes,
  SYMBOL_NOTES_DIRECTIVE,
  SYMBOL_NOTES_SCHEMA,
  symbolNoteBatches,
  symbolNotesPrompt,
  type SymbolCandidate,
  type SymbolNote,
} from './symbol-notes';

/** Batches asked at once: the notes are short, and the explanation's own writers may be running too. */
const PARALLEL_BATCHES = 3;

export interface SymbolNotesRequest {
  candidates: readonly SymbolCandidate[];
  /** The notes of the explanation this one replaces: symbols whose content key matches keep theirs. */
  previous?: readonly SymbolNote[];
  model: GenerateOptions['model'];
  effort?: GenerateOptions['effort'];
  instructions?: string;
  signal?: AbortSignal;
  /**
   * Stops early without failing: the batches still running are cancelled and the notes finished so far come back.
   * The explanation's deadline for its notes (src/main.ts), so they never hold it back for long.
   */
  stop?: AbortSignal;
  generate: (options: GenerateOptions) => Promise<string>;
  onProgress?: (done: number, total: number) => void;
  /** Collects the notes left out because they quote code their symbol's source lacks (lib/anchor-checks.ts). */
  dropped?: AnchorDrop[];
}

/**
 * The explanation's symbol notes (lib/symbol-notes.ts): saved notes whose symbol did not change, and one model call
 * per batch for the rest, with structured output. A CLI without the structured-output flag, or an answer that does
 * not parse, is asked once more for plain JSON, read with the usual repair. A batch that still fails has no notes
 * (fail closed: the explanation is never held back by its notes); `stop` keeps what is finished; cancellation
 * still cancels.
 */
export async function generateSymbolNotes(request: SymbolNotesRequest): Promise<SymbolNote[]> {
  const { kept, todo } = reuseSymbolNotes(request.candidates, request.previous);
  const batches = symbolNoteBatches(todo);
  console.log(
    `[symbol-notes] ${request.candidates.length} changed symbols: ${kept.length} kept, ${todo.length} to write in ${batches.length} batches`
  );
  const written: SymbolNote[][] = batches.map(() => []);
  let next = 0,
    done = 0;
  request.onProgress?.(0, batches.length);
  const systemPrompt =
    SYMBOL_NOTES_DIRECTIVE +
    (request.instructions?.trim()
      ? `\n\nReviewer preferences for wording (never for the format):\n${request.instructions.trim()}`
      : '');
  const signals = [request.signal, request.stop].filter((one): one is AbortSignal => !!one);
  const callSignal = signals.length > 1 ? AbortSignal.any(signals) : signals[0];
  const ask = async (batch: readonly SymbolCandidate[], structured: boolean) => {
    const text = await request.generate({
      usageKind: 'symbol-notes',
      model: request.model,
      effort: request.effort,
      thinking: false,
      isolated: true,
      signal: callSignal,
      systemPrompt,
      content: symbolNotesPrompt(batch),
      ...(structured ? { jsonSchema: SYMBOL_NOTES_SCHEMA } : {}),
    });
    return parseSymbolNotes(parseModelJson(text), batch, request.dropped);
  };
  const run = async (batch: readonly SymbolCandidate[]): Promise<SymbolNote[]> => {
    try {
      return await ask(batch, true);
    } catch (error) {
      request.signal?.throwIfAborted();
      if (request.stop?.aborted) return [];
      console.warn(
        `[symbol-notes] ${unsupportedSchemaFlag(error) ? 'Structured output unavailable' : 'Structured answer failed'}; asking for plain JSON:`,
        error instanceof Error ? error.message : error
      );
    }
    try {
      return await ask(batch, false);
    } catch (error) {
      request.signal?.throwIfAborted();
      if (request.stop?.aborted) return [];
      console.warn(
        '[symbol-notes] A batch failed; its symbols have no notes:',
        error instanceof Error ? error.message : error
      );
      return [];
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(PARALLEL_BATCHES, batches.length) }, async () => {
      while (next < batches.length && !request.stop?.aborted) {
        request.signal?.throwIfAborted();
        const index = next++;
        written[index] = await run(batches[index]);
        request.onProgress?.(++done, batches.length);
      }
    })
  );
  // In the candidates' order: by file, then line.
  const byKey = new Map([...kept, ...written.flat()].map((note) => [note.key, note]));
  return request.candidates.flatMap((candidate) => {
    const note = byKey.get(candidate.key);
    return note ? [note] : [];
  });
}
