// Emojis hold characters that display nothing on their own: selectors, joiners, and the tags of the
// flags of England, Scotland and Wales. Elsewhere such characters are shown as text.
const EMOJI_OR_HIDDEN_CHARACTER =
  /(\u{1f3f4}\u{e0067}\u{e0062}(?:\u{e0065}\u{e006e}\u{e0067}|\u{e0073}\u{e0063}\u{e0074}|\u{e0077}\u{e006c}\u{e0073})\u{e007f}|\p{Emoji}[\ufe0e\ufe0f\p{Emoji_Modifier}]?(?:\u200d\p{Extended_Pictographic}[\ufe0f\p{Emoji_Modifier}]?)*)|[\p{Cc}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\ufff9-\ufffb]/gu;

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
    EMOJI_OR_HIDDEN_CHARACTER,
    (match, emoji?: string) => emoji ?? toEscapeSequence(match),
  );
}

export function toVisibleText(text: string, indent: number): string {
  return text
    .split('\n')
    .map(toVisibleLine)
    .join(`\n${' '.repeat(indent)}`);
}
