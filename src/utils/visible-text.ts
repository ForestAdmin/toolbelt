// Directional overrides and isolates are format characters, not control ones, yet they reorder a line.
const HIDDEN_CHARACTERS = /[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu;

function toEscapeSequence(character: string): string {
  const inJson = JSON.stringify(character).slice(1, -1);

  return inJson === character
    ? `\\u${character.charCodeAt(0).toString(16).padStart(4, '0')}`
    : inJson;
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
