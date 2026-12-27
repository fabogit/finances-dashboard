import { z } from 'zod';
import {
  LONE_SURROGATE_ERROR,
  noLoneSurrogate,
  NUL_CHARACTER_ERROR,
  noNulCharacter,
} from './text.schema.js';

describe('noNulCharacter', () => {
  const text = z.string().trim().min(1).max(5).check(noNulCharacter);

  it('refuses a NUL character wherever it is, with a message for the field', () => {
    for (const value of ['\u0000', 'a\u0000', '\u0000a', 'a\u0000b']) {
      const result = text.safeParse(value);
      expect(result.error?.issues.map((issue) => issue.message)).toEqual([
        NUL_CHARACTER_ERROR,
      ]);
    }
  });

  it('accepts text without one, accents and symbols included', () => {
    expect(text.parse('Café')).toBe('Café');
    expect(text.parse('50€ ✓')).toBe('50€ ✓');
  });

  it('finds it after trimming, which does not remove it', () => {
    expect(text.safeParse('  a\u0000  ').success).toBe(false);
  });

  it('reports it next to the other checks of the field', () => {
    const result = text.safeParse('abcdef\u0000');
    expect(result.error?.issues.map((issue) => issue.code)).toEqual([
      'too_big',
      'custom',
    ]);
  });

  it('adds nothing to the JSON Schema that Swagger shows', () => {
    expect(z.toJSONSchema(text)).toEqual(
      z.toJSONSchema(z.string().trim().min(1).max(5)),
    );
  });
});

describe('noLoneSurrogate', () => {
  const text = z.string().check(noLoneSurrogate);

  it('refuses half of a surrogate pair wherever it is, with a message for the field', () => {
    for (const value of ['\ud800', 'a\udc00', '\ud83da', '\udc00\ud800']) {
      const result = text.safeParse(value);
      expect(result.error?.issues.map((issue) => issue.message)).toEqual([
        LONE_SURROGATE_ERROR,
      ]);
    }
  });

  it('accepts a character written as a whole pair', () => {
    expect(text.parse('Bar 🍕')).toBe('Bar 🍕');
  });
});
