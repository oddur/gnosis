import { addUsage, claudeUsage, type ModelUsage } from '../model-usage';
import type { GenerateOptions } from '../provider';

// No Node imports: browser fixtures replay recorded streams through this parser.
/**
 * Parse `claude -p --output-format stream-json --verbose --include-partial-messages`.
 * Text arrives as partial deltas; complete `tool_use` blocks, with their input,
 * arrive in `assistant` messages. A partial `content_block_start` only names the tool.
 */
export function createClaudeEventHandler({
  onChunk,
  onToolUse,
  onToolCall,
  onToolResult,
}: Pick<GenerateOptions, 'onChunk' | 'onToolUse' | 'onToolCall' | 'onToolResult'>) {
  let fullText = '';
  let streamError = '';
  /**
   * The answer of a `--json-schema` run, set only by a final result that is not an error (and, when it says, of subtype success): its `structured_output`,
   * else the last StructuredOutput call's input. A failed run has none, so callers fall back to plain JSON.
   */
  let structured: unknown;
  let lastStructuredCall: unknown;
  const calls = new Set<string>();
  /** The final result's usage: the whole call, every turn included. */
  let resultUsage: ModelUsage | undefined;
  /** Each message's usage from its stream events, for a result without usage: input at the start, output updated by deltas. */
  const messageUsage: Record<string, unknown>[] = [];
  return {
    processLine: (line: string): void => {
      const trimmed = line.trim();
      if (!trimmed) return;
      try {
        const outer = JSON.parse(trimmed) as Record<string, unknown>;
        if (outer.type === 'result') {
          resultUsage = claudeUsage(outer.usage) ?? resultUsage;
          if (outer.is_error === true && typeof outer.result === 'string') {
            streamError = outer.result;
          } else if (typeof outer.result === 'string') {
            fullText = outer.result;
          }
          structured =
            outer.is_error === true || (outer.subtype !== undefined && outer.subtype !== 'success')
              ? undefined
              : outer.structured_output !== undefined && outer.structured_output !== null
                ? outer.structured_output
                : lastStructuredCall;
          return;
        }
        // Tool results come back as `user` messages, each block naming the call it answers.
        if (outer.type === 'user') {
          const message = outer.message as { content?: unknown } | undefined;
          for (const block of Array.isArray(message?.content) ? message.content : []) {
            const b = block as Record<string, unknown> | null;
            if (b?.type !== 'tool_result' || typeof b.tool_use_id !== 'string') continue;
            const output =
              typeof b.content === 'string'
                ? b.content
                : Array.isArray(b.content)
                  ? b.content
                      .map((part) =>
                        part && typeof part === 'object' && typeof (part as { text?: unknown }).text === 'string'
                          ? (part as { text: string }).text
                          : ''
                      )
                      .filter(Boolean)
                      .join('\n')
                  : '';
            onToolResult?.({ id: b.tool_use_id, output, isError: b.is_error === true });
          }
          return;
        }
        if (outer.type === 'assistant') {
          const message = outer.message as { content?: unknown } | undefined;
          for (const block of Array.isArray(message?.content) ? message.content : []) {
            const b = block as Record<string, unknown> | null;
            if (b?.type !== 'tool_use' || typeof b.name !== 'string') continue;
            // Structured output arrives as a call of this tool; it is the answer, not a tool the trace shows.
            if (b.name === 'StructuredOutput') {
              if (b.input && typeof b.input === 'object') lastStructuredCall = b.input;
              continue;
            }
            const id = typeof b.id === 'string' ? b.id : undefined;
            if (id && calls.has(id)) continue;
            if (id) calls.add(id);
            const input = b.input && typeof b.input === 'object' ? (b.input as Record<string, unknown>) : undefined;
            onToolCall?.({ id, name: b.name, input });
          }
          return;
        }
        if (outer.type !== 'stream_event') return;
        const inner = outer.event as Record<string, unknown> | undefined;
        if (!inner) return;
        if (inner.type === 'message_start') {
          const usage = (inner.message as { usage?: unknown } | undefined)?.usage;
          messageUsage.push(usage && typeof usage === 'object' ? { ...(usage as Record<string, unknown>) } : {});
          return;
        }
        if (inner.type === 'message_delta') {
          // A delta's counts are cumulative for its message: they replace the start's.
          const usage = inner.usage;
          if (usage && typeof usage === 'object' && messageUsage.length)
            Object.assign(messageUsage[messageUsage.length - 1], usage);
          return;
        }
        if (inner.type === 'content_block_start') {
          const block = inner.content_block as Record<string, unknown> | undefined;
          if (block?.type === 'tool_use' && typeof block.name === 'string') {
            onToolUse?.(block.name);
          }
          return;
        }
        if (inner.type !== 'content_block_delta') return;
        const delta = inner.delta as Record<string, unknown> | undefined;
        if (!delta) return;
        if (delta.type === 'thinking_delta' && typeof delta.thinking === 'string') {
          onChunk?.(delta.thinking, true);
        } else if (delta.type === 'text_delta' && typeof delta.text === 'string') {
          fullText += delta.text;
          onChunk?.(delta.text, false);
        }
      } catch {
        // not a JSON event
      }
    },
    getText: () => fullText,
    getStructured: () => structured,
    getError: () => streamError,
    /**
     * The call's token usage: the final result's, else the sum of its messages' stream events. Undefined when the
     * stream reported none; never estimated.
     */
    getUsage: (): ModelUsage | undefined =>
      resultUsage ?? messageUsage.reduce<ModelUsage | undefined>((sum, usage) => addUsage(sum, claudeUsage(usage)), undefined),
  };
}

/** The result event of `claude -p --output-format json`: the answer, or the error that ended the call; and its usage. */
export interface ClaudeJsonResult {
  text?: string;
  error?: string;
  usage?: ModelUsage;
}

const isEvent = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value) && typeof (value as { type?: unknown }).type === 'string';

/**
 * The result in JSON output: one result object (or, from some versions, an array of events ending with it). Undefined
 * when the output is not the CLI's JSON at all. An error result (`is_error`, or a subtype other than success) or JSON
 * events without a result give `error`, never the envelope as an answer.
 */
export function claudeJsonResult(stdout: string): ClaudeJsonResult | undefined {
  let value: unknown;
  try {
    value = JSON.parse(stdout);
  } catch {
    return undefined;
  }
  const events: unknown[] = Array.isArray(value) ? value : [value];
  if (!events.length || !events.every(isEvent)) return undefined;
  const result = [...events].reverse().find((event) => event.type === 'result');
  if (!result) return { error: 'Claude returned no result.' };
  const usage = claudeUsage(result.usage);
  const text = typeof result.result === 'string' ? result.result.trim() : '';
  const failed = result.is_error === true || (result.subtype !== undefined && result.subtype !== 'success');
  if (failed || typeof result.result !== 'string')
    return {
      error: text || `Claude returned no answer${typeof result.subtype === 'string' ? ` (${result.subtype})` : ''}.`,
      ...(usage ? { usage } : {}),
    };
  return { text: result.result, ...(usage ? { usage } : {}) };
}

/**
 * The answer of JSON output and its usage. Throws the result's own message for an error result. Output that is not
 * the CLI's JSON is returned as the text, unchanged.
 */
export function readClaudeJsonResult(stdout: string): { text: string; usage?: ModelUsage } {
  const result = claudeJsonResult(stdout);
  if (!result) return { text: stdout };
  if (result.error !== undefined) throw new Error(result.error);
  return { text: result.text ?? '', ...(result.usage ? { usage: result.usage } : {}) };
}
