import { RE2JS, RE2JSSyntaxException } from 're2js';

/*
 * The regular expressions of the rules ("matches", D-93), behind an interface
 * of ours: the only file that imports re2js. Its time grows in proportion to
 * the text, where the engine of JavaScript can take seconds on an expression
 * such as `(a+)+$`. An expression written to be slow still takes over 10 ms on
 * a text of 500 characters: whoever runs many pauses in between
 * (engine/rule-engine.ts). The
 * syntax is that of RE2 (https://github.com/google/re2/wiki/Syntax): no
 * lookahead, lookbehind nor backreference, and `\b` knows ASCII letters only.
 * The option LOOKBEHINDS stays off: it brought a quadratic time
 * (GHSA-gg6h-894w-4m9c). The seed reads this file too, so it imports nothing
 * of the application.
 */

/** The longest expression, the same 200 characters as any text of a condition. */
export const REGULAR_EXPRESSION_MAX_LENGTH = 200;

/**
 * The largest expression once compiled, in the instructions re2js counts. The
 * length does not bound the work: repetitions multiply, and 131 characters can
 * give almost 50,000 instructions, close to a second for one text. A plain
 * text of 200 characters has about 200, and real expressions fewer than 150.
 */
export const REGULAR_EXPRESSION_MAX_SIZE = 300;

/**
 * How long an expression works before it is compiled again. re2js keeps the
 * states it meets, up to megabytes for one expression written to have many,
 * and only dropping the compiled expression frees them: 600 of those held 3
 * GB, and hold 7 MB this way. An ordinary expression takes hundreds of texts
 * to work a millisecond, and compiling it takes less than one.
 */
export const RENEW_AFTER_MS = 1;

/** An expression ready to be evaluated on many texts. */
export interface RegularExpression {
  /** Whether it matches any part of the text, ignoring case. */
  test(text: string): boolean;
}

/**
 * The expression is not valid, not supported, too long or too large. The
 * message is the reason alone and never holds the expression: the messages of
 * refused requests reach the log.
 */
export class InvalidRegularExpressionError extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = 'InvalidRegularExpressionError';
  }
}

/** Compiles an expression; throws InvalidRegularExpressionError. */
export function compileRegularExpression(source: string): RegularExpression {
  if (source === '') {
    throw new InvalidRegularExpressionError('must not be empty');
  }
  if (source.length > REGULAR_EXPRESSION_MAX_LENGTH) {
    throw new InvalidRegularExpressionError(
      `must have at most ${REGULAR_EXPRESSION_MAX_LENGTH} characters`,
    );
  }
  const compiled = compile(source);
  if (compiled.programSize() > REGULAR_EXPRESSION_MAX_SIZE) {
    throw new InvalidRegularExpressionError(
      `its repetitions make it too large: at most ${REGULAR_EXPRESSION_MAX_SIZE} instructions once compiled`,
    );
  }
  let current: RE2JS | null = compiled;
  let worked = 0;
  return {
    test: (text) => {
      const start = performance.now();
      current ??= compile(source);
      const isMatch = current.test(text);
      worked += performance.now() - start;
      if (worked > RENEW_AFTER_MS) {
        current = null;
        worked = 0;
      }
      return isMatch;
    },
  };
}

/** Why an expression is refused, or null when it is accepted. */
export function regularExpressionProblem(source: string): string | null {
  try {
    compileRegularExpression(source);
    return null;
  } catch (error) {
    if (error instanceof InvalidRegularExpressionError) return error.message;
    throw error;
  }
}

function compile(source: string): RE2JS {
  try {
    return RE2JS.compile(source, RE2JS.CASE_INSENSITIVE);
  } catch (error) {
    // The message of re2js quotes the expression; its description does not.
    throw new InvalidRegularExpressionError(
      error instanceof RE2JSSyntaxException
        ? error.getDescription()
        : 'not supported',
    );
  }
}
