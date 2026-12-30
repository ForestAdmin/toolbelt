import { toVisibleLine, toVisibleText } from '../../src/utils/visible-text';

describe('visible text', () => {
  describe('toVisibleLine', () => {
    it.each([
      ['an escape character', 'a\u001b[31mb', 'a\\u001b[31mb'],
      ['a carriage return', 'a\rb', 'a\\rb'],
      ['a line break', 'a\nb', 'a\\nb'],
      ['a tab', 'a\tb', 'a\\tb'],
      ['a delete character', 'a\u007fb', 'a\\u007fb'],
      ['an 8-bit control character', 'a\u009bb', 'a\\u009bb'],
      ['a direction override', 'a\u202eb', 'a\\u202eb'],
      ['a direction isolate', 'a\u2066b\u2069', 'a\\u2066b\\u2069'],
      ['a zero-width space', 'a\u200bb', 'a\\u200bb'],
      ['a soft hyphen', 'a\u00adb', 'a\\u00adb'],
      ['a byte order mark', '\ufeffab', '\\ufeffab'],
      ['a line separator', 'a\u2028b', 'a\\u2028b'],
      ['a tag character', 'a\u{e0061}b', 'a\\udb40\\udc61b'],
      ['a direction mark', 'a\u200fb', 'a\\u200fb'],
      ['a joiner between letters', 'a\u200db', 'a\\u200db'],
      ['a variation selector after a letter', 'a\ufe0fb', 'a\\ufe0fb'],
      ['a second variation selector', '❤\ufe0f\ufe0f', '❤\ufe0f\\ufe0f'],
      ['a supplementary variation selector', 'a\u{e0100}b', 'a\\udb40\\udd00b'],
      ['a blank letter', 'a\u3164b', 'a\\u3164b'],
      ['a tag character after a plain flag', '🏴\u{e0061}', '🏴\\udb40\\udc61'],
      ['a variation selector after a digit', 'a1\ufe0f', 'a1\\ufe0f'],
      ['a joiner between a digit and a sign', '1\u200d©', '1\\u200d©'],
      ['a variation selector after an emoji that needs none', '🚚\ufe0f', '🚚\\ufe0f'],
      ['a text variation selector', '❤\ufe0e', '❤\\ufe0e'],
      ['a backslash', 'a\\tb', 'a\\\\tb'],
    ])('shows %s as text', (_, text, expected) => {
      expect.assertions(1);
      expect(toVisibleLine(text)).toBe(expected);
    });

    it.each([
      ['accents', 'Numéro de référence, e\u0301'],
      ['emojis made of several characters', '👩‍💻 👩🏽‍💻 👨‍👩‍👧 🇫🇷 ❤️ ❤️‍🔥 🏳️‍🌈 🏴‍☠️ 1️⃣ ©️'],
      ['flags of regions', 'a 🏴\u{e0067}\u{e0062}\u{e0065}\u{e006e}\u{e0067}\u{e007f} b'],
      ['narrow spaces', 'Prix\u202f: 10\u00a0€'],
      ['right-to-left text', 'حالة الطلب שלום'],
      ['an empty text', ''],
    ])('keeps %s', (_, text) => {
      expect.assertions(1);
      expect(toVisibleLine(text)).toBe(text);
    });
  });

  describe('toVisibleText', () => {
    it('keeps the line breaks and indents the lines after the first', () => {
      expect.assertions(1);
      expect(toVisibleText('one\ntwo\n\nthree', 4)).toBe('one\n    two\n    \n    three');
    });

    it('shows the other control characters as text on every line', () => {
      expect.assertions(1);
      expect(toVisibleText('one\r\ntwo\u001b[0m', 2)).toBe('one\\r\n  two\\u001b[0m');
    });
  });
});
