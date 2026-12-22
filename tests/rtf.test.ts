import { describe, expect, it } from 'vitest';
import { parseRtf } from '../src/profiles/rtf.ts';

describe('parseRtf', () => {
  it('extracts plain text and the default font and size', () => {
    const parsed = parseRtf(
      '{\\rtf1\\ansi\\deff0{\\fonttbl{\\f0\\fnil Arial;}}\\fs24 Hello \\b bold\\b0  world\\par next}',
    );
    expect(parsed.text).toBe('Hello bold world\nnext');
    expect(parsed.fontFace).toBe('Arial');
    expect(parsed.fontSize).toBe(12);
    expect(parsed.bold).toBe(false);
  });

  it('decodes escapes and Unicode while skipping non-text destinations', () => {
    const parsed = parseRtf(
      "{\\rtf1{\\colortbl;\\red255\\green0\\blue0;}\\cf1 Caf\\'e9 \\u8364? \\{x\\}}",
    );
    expect(parsed.text).toBe('Café € {x}');
  });

  it('reports the first text run bold and italic state', () => {
    const parsed = parseRtf('{\\rtf1\\fs20\\b\\i Bold}');
    expect(parsed).toMatchObject({
      text: 'Bold',
      fontSize: 10,
      bold: true,
      italic: true,
    });
  });
});
