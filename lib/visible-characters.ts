/**
 * Characters that change how text reads without being seen: bidi controls (the "Trojan Source" reordering), zero-width
 * characters, the soft hyphen, BOMs and Unicode tag characters. An exported explanation shows each as a visible marker
 * such as `[U+202E]`, in its code and its prose, so a reader can't be shown text that differs from what it is.
 * Tab, line feed and carriage return stay as they are.
 */
// eslint-disable-next-line no-control-regex -- control characters are what it finds
const HIDDEN = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u206f\ufeff\ufff9-\ufffb]|\udb40[\udc00-\udc7f]/g;

const marker = (character: string) =>
  `[U+${(character.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, '0')}]`;

/** The text with each hidden character replaced by its visible marker. */
export const showHiddenCharacters = (text: string): string => text.replace(HIDDEN, marker);

/** Whether the text holds a hidden character. */
export const hasHiddenCharacters = (text: string): boolean => {
  HIDDEN.lastIndex = 0;
  const found = HIDDEN.test(text);
  HIDDEN.lastIndex = 0;
  return found;
};
