// Format characters are not control ones, yet some reorder a line or do not display at all. Tag
// characters are kept in the flag of a region, which is a black flag and up to six of them.
const HIDDEN_CHARACTERS =
  /[\p{Cc}\u00ad\u200b\u2028-\u202e\u2060-\u206f\ufeff]|(?<!\u{1f3f4}[\u{e0020}-\u{e007e}]{0,5})[\u{e0000}-\u{e007f}]/gu;

function toEscapeSequence(character: string): string {
  const inJson = JSON.stringify(character).slice(1, -1);
  if (inJson !== character) return inJson;

  return character
    .split('')
    .map(unit => `\\u${unit.charCodeAt(0).toString(16).padStart(4, '0')}`)
    .join('');
}

export function toVisibleLine(text: string): string {
  return text.replace(HIDDEN_CHARACTERS, toEscapeSequence);
}

export function toVisibleText(text: string, indent: number): string {
  return text
    .split('\n')
    .map(toVisibleLine)
    .join(`\n${' '.repeat(indent)}`);
}
