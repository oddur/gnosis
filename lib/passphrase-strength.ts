import { normalizePassphrase } from './passphrase-crypto';

/**
 * The export dialog's hint for a passphrase the user types (components/ExplanationExportDialog.tsx). A rough estimate,
 * not a guarantee: it counts the character classes used, and gives little for runs ("aaaa", "1234"), repeats of a
 * shorter part and well-known passwords. Below the minimum length the dialog refuses; a weak one above it is a warning
 * the user may go past.
 */

export const MIN_PASSPHRASE_LENGTH = 12;
/** Below this many estimated bits a passphrase is weak; at or above STRONG_BITS it is strong. */
export const WEAK_BITS = 50;
export const STRONG_BITS = 70;

export type PassphraseLevel = 'too-short' | 'weak' | 'fair' | 'strong';

export interface PassphraseStrength {
  level: PassphraseLevel;
  /** Length in characters, after the trim both sides apply. */
  length: number;
  bits: number;
}

const COMMON = ['password', 'passphrase', 'qwerty', 'azerty', 'letmein', 'iloveyou', 'welcome', 'admin', 'monkey', 'dragon', 'secret', 'gnosis', 'abc123', '123456', '654321', '000000', '111111'];

function poolSize(chars: readonly string[]): number {
  let pool = 0;
  if (chars.some((c) => /[a-z]/.test(c))) pool += 26;
  if (chars.some((c) => /[A-Z]/.test(c))) pool += 26;
  if (chars.some((c) => /[0-9]/.test(c))) pool += 10;
  if (chars.some((c) => c === ' ')) pool += 1;
  if (chars.some((c) => /[!-/:-@[-`{-~]/.test(c))) pool += 33;
  if (chars.some((c) => c > '~')) pool += 100;
  return Math.max(pool, 1);
}

/** Bits for a run of characters: each worth log2(pool), but a repeat of or a step from the one before it, 1 bit. */
function runBits(chars: readonly string[], perChar: number): number {
  let bits = 0;
  chars.forEach((char, index) => {
    const before = chars[index - 1];
    const step = before === undefined ? Infinity : Math.abs((char.codePointAt(0) ?? 0) - (before.codePointAt(0) ?? 0));
    bits += step <= 1 ? 1 : perChar;
  });
  return bits;
}

/** The shortest part the text is whole copies of. */
function repeatUnit(chars: readonly string[]): number {
  for (let size = 1; size <= chars.length / 2; size++) {
    if (chars.length % size) continue;
    if (chars.every((char, index) => char === chars[index % size])) return size;
  }
  return chars.length;
}

export function passphraseStrength(text: string): PassphraseStrength {
  const chars = Array.from(normalizePassphrase(text));
  const length = chars.length;
  const perChar = Math.log2(poolSize(chars));
  const unit = repeatUnit(chars);
  // Matched and cut in lower case: one string for both, as lowering can change a string's length ('İ' becomes two units).
  let core = chars.slice(0, unit).join('').toLowerCase();
  // A well-known password counts as one guess from a short list: about 10 bits, however often it appears.
  let bits = 0;
  for (const word of COMMON) {
    let found = false;
    for (let at = core.indexOf(word); at >= 0; at = core.indexOf(word)) {
      const before = core.length;
      core = core.slice(0, at) + core.slice(at + word.length);
      found = true;
      if (core.length >= before) break;
    }
    if (found) bits += 10;
  }
  bits += runBits(Array.from(core), perChar) + (unit < length ? Math.log2(length / unit) : 0);
  bits = Math.round(bits);
  const level: PassphraseLevel = length < MIN_PASSPHRASE_LENGTH ? 'too-short' : bits < WEAK_BITS ? 'weak' : bits < STRONG_BITS ? 'fair' : 'strong';
  return { level, length, bits };
}
