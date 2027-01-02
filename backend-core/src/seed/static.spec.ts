import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

/*
 * Rules of the generator that a test of its output cannot see, read from its
 * source: what it may import (it runs outside the per-user extension of #108,
 * with its own Prisma client, D-131) and what it must never write (the local
 * time zone and unseeded randomness, which break D-132 and DM-1; a nested
 * `connect`, which takes `userId` from the connected row, D-111; a name key
 * that does not come from `toNameKey`, D-110).
 */

const SRC = resolve(import.meta.dirname, '..');
const SEED = join(SRC, 'seed');

/** Packages the generator may import: its own client and adapter, Zod, Node. */
const ALLOWED_PACKAGES = [
  /^node:/,
  /^@prisma\/client$/,
  /^@prisma\/adapter-pg$/,
  /^zod$/,
];

/**
 * Files outside `src/seed/` it may import: pure, and importing nothing but
 * what is named here. The rules read their regular expressions with re2js,
 * and the seed must refuse the ones they refuse (RUL-9). The exact hash of the
 * import (D-86) takes only types from the two files that follow it.
 */
const ALLOWED_OUTSIDE = new Map<string, string[]>([
  [join(SRC, 'common', 'name-key.ts'), []],
  [join(SRC, 'common', 'bootstrap-categories.ts'), []],
  [join(SRC, 'modules', 'rules', 'regular-expression.ts'), ['re2js']],
  [join(SRC, 'modules', 'import-templates', 'import-columns.ts'), []],
  [
    join(SRC, 'modules', 'imports', 'import-hash.ts'),
    ['node:crypto', './file/import-row.js'],
  ],
  [
    join(SRC, 'modules', 'imports', 'file', 'import-row.ts'),
    [
      '../../../common/calendar-date.js',
      '../../import-templates/import-columns.js',
    ],
  ],
  [join(SRC, 'common', 'calendar-date.ts'), ['zod']],
]);

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return path.endsWith('.ts') && !path.endsWith('.spec.ts') ? [path] : [];
  });
}

function specifiersOf(source: string): string[] {
  return [
    ...source.matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*)['"]([^'"]+)['"]/g),
  ].map((match) => match[1]);
}

/** Problems with one import, given the file that has it: empty if it is fine. */
function importProblem(file: string, specifier: string): string | null {
  if (!specifier.startsWith('.')) {
    if (ALLOWED_OUTSIDE.get(file)?.includes(specifier)) return null;
    return ALLOWED_PACKAGES.some((pattern) => pattern.test(specifier))
      ? null
      : `${relative(SRC, file)} imports the package ${specifier}`;
  }
  const target = resolve(dirname(file), specifier.replace(/\.js$/, '.ts'));
  if (target.startsWith(SEED + '/') || ALLOWED_OUTSIDE.has(target)) return null;
  return `${relative(SRC, file)} imports ${relative(SRC, target)}`;
}

/** The source without its comments, keeping every line break so that line numbers stay true. */
function withoutComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, ''))
    .replace(/\/\/.*$/gm, '');
}

/**
 * What a source breaks, as one text per match with its line number; empty when
 * it keeps every rule. The patterns run over the whole source, so a call split
 * over several lines is seen too.
 */
function ruleProblems(source: string): string[] {
  const rules: [RegExp, string][] = [
    [
      /\.(?:get|set)(?:Date|Day|Month|FullYear|Year|Hours|Minutes|Seconds|Milliseconds|TimezoneOffset)\(/g,
      'a local-time Date method (use the UTC ones, DM-1)',
    ],
    [
      /new Date\([^()]*,/g,
      'the local Date constructor with several arguments (use Date.UTC, DM-1)',
    ],
    [
      /new Date\(\s*['"`][^'"`]*T\d{2}:\d{2}[^'"`Z+]*['"`]\s*\)|\bDate\.parse\(/g,
      'a date read from text, which may be taken as local time (use Date.UTC, DM-1)',
    ],
    [
      /\.(?:toLocale\w*|toDateString|toTimeString)\(/g,
      'a conversion that depends on the machine locale or time zone',
    ],
    [
      /Math\.random|randomUUID|randomBytes|Date\.now/g,
      'unseeded randomness or the clock (D-132)',
    ],
    [
      /\b(?:connect|connectOrCreate|disconnect)\s*:/g,
      'a nested connect, which takes userId from the connected row (D-111)',
    ],
    [/\.toLowerCase\(/g, 'a name key not computed with toNameKey (D-110)'],
  ];
  const code = withoutComments(source);
  return rules.flatMap(([pattern, why]) =>
    [...code.matchAll(pattern)].map((match) => {
      const line = code.slice(0, match.index).split('\n').length;
      return `${why}, line ${String(line)}: ${match[0].replace(/\s+/g, ' ')}`;
    }),
  );
}

describe('the source of the seed generator', () => {
  const files = sourceFiles(SEED);

  it('finds the generator', () => {
    expect(files.map((f) => relative(SEED, f))).toEqual(
      expect.arrayContaining([
        'main.ts',
        'write.ts',
        'builder.ts',
        'profiles/demo.ts',
      ]),
    );
  });

  it('imports only its own files, the pure ones it shares with the application, and its packages (D-131)', () => {
    const problems: string[] = [];
    const seen = new Set<string>();
    const visit = (file: string): void => {
      if (seen.has(file)) return;
      seen.add(file);
      for (const specifier of specifiersOf(readFileSync(file, 'utf8'))) {
        const problem = importProblem(file, specifier);
        if (problem) problems.push(problem);
        else if (specifier.startsWith('.')) {
          visit(resolve(dirname(file), specifier.replace(/\.js$/, '.ts')));
        }
      }
    };
    files.forEach(visit);
    expect(problems).toEqual([]);
    // the shared files really are reached, and import only what is named for them
    for (const [file, imports] of ALLOWED_OUTSIDE) {
      expect(seen).toContain(file);
      expect(specifiersOf(readFileSync(file, 'utf8'))).toEqual(imports);
    }
  });

  it('never uses the local time zone, unseeded randomness, a nested connect or a hand-made name key', () => {
    const problems = files.flatMap((file) =>
      ruleProblems(readFileSync(file, 'utf8')).map(
        (p) => `${relative(SEED, file)}: ${p}`,
      ),
    );
    expect(problems).toEqual([]);
  });
});

describe('the rules of the generator', () => {
  it.each([
    [
      'new Application(1)',
      "import { Injectable } from '@nestjs/common';",
      true,
    ],
    [
      'PrismaService',
      "import { PrismaService } from '../prisma/prisma.service.js';",
      true,
    ],
    ['nestjs-cls', "import { ClsService } from 'nestjs-cls';", true],
    [
      'a file of the application',
      "import { x } from '../common/env.schema.js';",
      true,
    ],
    ['re2js, outside its file', "import { RE2JS } from 're2js';", true],
    ['name-key', "import { toNameKey } from '../common/name-key.js';", false],
    ['zod', "import { z } from 'zod';", false],
    ['the client', "import { PrismaClient } from '@prisma/client';", false],
  ] as [string, string, boolean][])(
    'flags %s only when forbidden',
    (_name, line, forbidden) => {
      const file = join(SEED, 'x.ts');
      const problems = specifiersOf(line)
        .map((s) => importProblem(file, s))
        .filter(Boolean);
      expect(problems.length > 0).toBe(forbidden);
    },
  );

  it.each([
    'const d = new Date(2026, 10, 1);',
    'd.getDate()',
    'd.setMonth(3)',
    'Math.random()',
    'crypto.randomUUID()',
    'const t = Date.now();',
    'user: { connect: { id } }',
    'const key = name.toLowerCase();',
    'const key = name.toLocaleLowerCase();',
    'const t = new Date(\n  2026,\n  10,\n);',
    "const t = new Date('2026-11-01T00:00');",
    "const t = Date.parse('2026-11-01');",
    'const s = d.toLocaleDateString();',
    'const s = d.toDateString();',
  ])('flags %s', (line) => {
    expect(ruleProblems(line)).toHaveLength(1);
  });

  it.each([
    'new Date(Date.UTC(2026, 10, 1))',
    'new Date(date.getTime() + 86_400_000)',
    'date.getUTCDate()',
    'await prisma.$disconnect();',
    '// d.getDate() in a comment',
    '/* new Date(2026, 10, 1) in a\n block comment */',
    "const t = new Date('2026-11-01T00:00:00Z');",
  ])('does not flag %s', (line) => {
    expect(ruleProblems(line)).toEqual([]);
  });
});
