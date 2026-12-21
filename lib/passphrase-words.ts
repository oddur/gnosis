import { EFF_LARGE_WORDLIST } from './eff-large-wordlist';

/**
 * Generated passphrases for an encrypted export (components/ExplanationExportDialog.tsx): words drawn uniformly from
 * the EFF's large wordlist with the system's cryptographic random source. Loaded on demand, as the list is 60 KB.
 */

export const PASSPHRASE_WORDS: readonly string[] = EFF_LARGE_WORDLIST.split(' ');
/** Six words: 6 × log2(7776) ≈ 77.5 bits, past the 64 the export asks for, before PBKDF2's work factor. */
export const GENERATED_WORD_COUNT = 6;

/** The entropy of a passphrase of `words` uniform draws from the list, in bits. */
export const generatedEntropyBits = (words = GENERATED_WORD_COUNT, listSize = PASSPHRASE_WORDS.length) => words * Math.log2(listSize);

type RandomFill = (array: Uint32Array<ArrayBuffer>) => Uint32Array<ArrayBuffer>;

/**
 * A passphrase of `words` words joined by spaces. Each index is a 32-bit value from `random` (the system's CSPRNG
 * unless a test passes another), with values past the largest multiple of the list's size drawn again, so every word
 * is equally likely.
 */
export function generatePassphrase(words = GENERATED_WORD_COUNT, random: RandomFill = (array) => crypto.getRandomValues(array)): string {
  const size = PASSPHRASE_WORDS.length;
  const limit = Math.floor(0x1_0000_0000 / size) * size;
  const picked: string[] = [];
  const buffer = new Uint32Array(words);
  while (picked.length < words) {
    random(buffer);
    for (const value of buffer) {
      if (picked.length === words) break;
      if (value < limit) picked.push(PASSPHRASE_WORDS[value % size]);
    }
  }
  return picked.join(' ');
}
