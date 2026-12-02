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
  return {
    processLine: (line: string): void => {
      const trimmed = line.trim();
      if (!trimmed) return;
      try {
        const outer = JSON.parse(trimmed) as Record<string, unknown>;
        if (outer.type === 'result') {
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
  };
}
