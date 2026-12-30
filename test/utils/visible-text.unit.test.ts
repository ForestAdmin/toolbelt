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
    ])('shows %s as text', (_, text, expected) => {
      expect.assertions(1);
      expect(toVisibleLine(text)).toBe(expected);
    });

    it.each([
      ['accents', 'Numéro de référence, e\u0301'],
      ['emojis made of several characters', '👩‍💻 🇫🇷 ❤️'],
      ['right-to-left text', 'حالة الطلب \u200fשלום'],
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
