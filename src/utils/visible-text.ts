// Emojis hold characters that display nothing on their own: selectors, joiners, and the tags of the
// flags of England, Scotland and Wales. Elsewhere such characters are shown as text. A backslash is
// doubled, so that a typed `\t` does not read as a tab.
const EMOJI_OR_ESCAPED_CHARACTER =
  /(\u{1f3f4}\u{e0067}\u{e0062}(?:\u{e0065}\u{e006e}\u{e0067}|\u{e0073}\u{e0063}\u{e0074}|\u{e0077}\u{e006c}\u{e0073})\u{e007f}|[0-9#*]\ufe0f\u20e3|(?:(?![0-9#*\p{Emoji_Presentation}])\p{Emoji}\ufe0f|\p{Extended_Pictographic}\p{Emoji_Modifier}?)(?:\u200d(?=\p{Extended_Pictographic}))?)|[\\\p{Cc}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\ufff9-\ufffb]/gu;

function toEscapeSequence(character: string): string {
  const inJson = JSON.stringify(character).slice(1, -1);
  if (inJson !== character) return inJson;

  return character
    .split('')
    .map(unit => `\\u${unit.charCodeAt(0).toString(16).padStart(4, '0')}`)
    .join('');
}

export function toVisibleLine(text: string): string {
  return text.replace(
    EMOJI_OR_ESCAPED_CHARACTER,
    (match, emoji?: string) => emoji ?? toEscapeSequence(match),
  );
}

export function toVisibleText(text: string, indent: number): string {
  return text
    .split('\n')
    .map(toVisibleLine)
    .join(`\n${' '.repeat(indent)}`);
}
