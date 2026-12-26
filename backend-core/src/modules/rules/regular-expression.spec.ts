import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { RE2JS } from 're2js';
import {
  compileRegularExpression,
  REGULAR_EXPRESSION_MAX_LENGTH,
  REGULAR_EXPRESSION_MAX_SIZE,
  regularExpressionProblem,
} from './regular-expression.js';

const SRC = resolve(import.meta.dirname, '..', '..');

describe('regular expressions of the rules', () => {
  it('finds the expression anywhere in the text, ignoring case', () => {
    const expression = compileRegularExpression('esselunga|coop');
    expect(expression.test('PAGAMENTO POS ESSELUNGA MILANO')).toBe(true);
    expect(expression.test('PAGAMENTO POS CONAD')).toBe(false);
    expect(compileRegularExpression('^CAFFÈ').test('caffè roma')).toBe(true);
  });

  it('gives the same answer every time, whatever it was asked before', () => {
    const expression = compileRegularExpression('A');
    expect([1, 2, 3].map(() => expression.test('BAR'))).toEqual([
      true,
      true,
      true,
    ]);
  });

  it('compiles again an expression that has worked long, with the same answers', () => {
    const compile = vi.spyOn(RE2JS, 'compile');
    // Written to be slow: it keeps many ways open to match, so it reads a text
    // with no digit to the end, and remembers megabytes of states.
    const expression = compileRegularExpression(
      '(?:[AEIOU].{40}|[LMN].{50}| .{80})*[0-9]',
    );
    const letters = 'abcdefghilmnopqrstuvz ';
    for (let row = 0; row < 20; row++) {
      const text = Array.from(
        { length: 500 },
        (_, i) => letters[(i * i + row * (i + 7)) % letters.length],
      ).join('');
      expect(expression.test(text)).toBe(false);
      expect(expression.test(`${text}1`)).toBe(true);
    }
    expect(compile.mock.calls.length).toBeGreaterThan(5);
    compile.mockRestore();
  });

  // RUL-9: refused on save, with a reason that never repeats the expression,
  // because the messages of refused requests reach the log.
  it.each([
    ['ESSELUNGA(', 'missing closing )'],
    ['[z-a]', 'invalid character class range'],
    ['(?=SEGRETO)', 'invalid or unsupported Perl syntax'],
    ['(?<=SEGRETO)x', 'invalid named capture'],
    ['(SEGRETO)\\1', 'invalid escape sequence'],
    ['a{1001}', 'invalid repeat count'],
  ])('refuses %s', (source, reason) => {
    const problem = regularExpressionProblem(source);
    expect(problem).toBe(reason);
    expect(problem).not.toContain('SEGRETO');
    expect(() => compileRegularExpression(source)).toThrow(reason);
  });

  it('refuses an empty expression, and one that is too long', () => {
    expect(regularExpressionProblem('')).toBe('must not be empty');
    const longest = 'A'.repeat(REGULAR_EXPRESSION_MAX_LENGTH);
    expect(regularExpressionProblem(longest)).toBeNull();
    expect(regularExpressionProblem(`${longest}A`)).toBe(
      'must have at most 200 characters',
    );
  });

  it('refuses a short expression whose repetitions make it too large', () => {
    // 20 characters, about two thousand instructions.
    expect(regularExpressionProblem('((.{1,31}){1,31}|b)c')).toBe(
      `its repetitions make it too large: at most ${REGULAR_EXPRESSION_MAX_SIZE} instructions once compiled`,
    );
    expect(regularExpressionProblem('^PAGAMENTO POS .*(ESSELUNGA|COOP)')).toBe(
      null,
    );
  });

  it('answers at once on a text where the engine of JavaScript takes seconds', () => {
    // (a+)+$ doubles the time of RegExp with each "a": 30 already take seconds.
    const expression = compileRegularExpression('(a+)+$');
    const started = performance.now();
    expect(expression.test(`${'a'.repeat(5000)}!`)).toBe(false);
    expect(performance.now() - started).toBeLessThan(500);
  });

  it('is the only file of the core that imports re2js', () => {
    const sources = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
        entry.isDirectory()
          ? sources(join(dir, entry.name))
          : [join(dir, entry.name)],
      );
    const importers = sources(SRC).filter(
      (file) =>
        !file.endsWith('.spec.ts') &&
        /from 're2js'/.test(readFileSync(file, 'utf8')),
    );
    expect(importers.map((file) => relative(SRC, file))).toEqual([
      'modules/rules/regular-expression.ts',
    ]);
  });
});
