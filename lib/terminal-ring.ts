/** How much of a terminal's output main keeps, so a reopened window or drawer can show it again. */
export const TERMINAL_RING_BYTES = 512 * 1024;

const utf8Length = (text: string) => {
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      bytes += 4;
      i++;
    } else bytes += 3;
  }
  return bytes;
};

/**
 * The last `limit` bytes (UTF-8) of a terminal's output. `end` counts every character ever pushed, so a reader that
 * replayed the snapshot can skip a live chunk it already has: one whose `end` is not past the snapshot's.
 */
export function createOutputRing(limit = TERMINAL_RING_BYTES) {
  const chunks: { text: string; bytes: number }[] = [];
  let bytes = 0;
  let end = 0;
  const trim = () => {
    while (bytes > limit && chunks.length > 1) bytes -= chunks.shift()?.bytes ?? 0;
    if (bytes <= limit || !chunks.length) return;
    // One chunk larger than the ring: keep its tail, starting on a whole character.
    // A UTF-16 unit is at most 3 bytes, so each pass drops at least a third of the excess and never too much.
    let text = chunks[0].text.slice(-limit);
    for (let excess = utf8Length(text) - limit; excess > 0; excess = utf8Length(text) - limit)
      text = text.slice(Math.ceil(excess / 3));
    if (/^[\udc00-\udfff]/.test(text)) text = text.slice(1);
    chunks[0] = { text, bytes: utf8Length(text) };
    bytes = chunks[0].bytes;
  };
  return {
    push(text: string): number {
      if (text) {
        const size = utf8Length(text);
        chunks.push({ text, bytes: size });
        bytes += size;
        end += text.length;
        trim();
      }
      return end;
    },
    snapshot(): { data: string; end: number } {
      return { data: chunks.map((chunk) => chunk.text).join(''), end };
    },
    /** `snapshot().end` without copying the output: for each batch sent. */
    end: () => end,
    bytes: () => bytes,
  };
}
export type OutputRing = ReturnType<typeof createOutputRing>;
