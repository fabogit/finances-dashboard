import { candidateOf, readExample } from '../../test/support/bank-files.js';
import { testId } from '../../test/support/ids.js';
import { toDbDate } from '../common/calendar-date.js';
import { decimalSeparatorSchema } from '../modules/import-templates/dto/import-template-fields.js';
import type { ImportCandidate } from '../modules/imports/file/import-row.js';
import { mapBankSheet } from '../modules/imports/file/map-bank-sheet.js';
import { importHasher } from '../modules/imports/import-hash.js';
import { parseArgs } from './args.js';
import { FIXTURE_TODAY } from './constants.js';
import type { SeedData } from './data.js';
import { buildProfile } from './profiles/index.js';

/*
 * Three of the example bank files of the import (test/fixtures/bank-files),
 * those with the layout of the templates of `demo`, have fixed dates, while
 * the profiles are built for a day. They match `demo` and `edge` only for
 * FIXTURE_TODAY, seed 1 and 12 months, and this test says where they do: the
 * lines whose exact hash (D-86) is already in the seeded ledger, the ones that
 * are new, and the two that exercise IMP-9 and IMP-21. The other example files
 * are read in modules/imports/file/example-files.spec.ts.
 */

const USER = testId('user');

function build(profile: 'demo' | 'edge'): SeedData {
  return buildProfile(
    parseArgs(
      [profile, '--today', FIXTURE_TODAY, '--seed', '1', '--months', '12'],
      { FIXED_USER_ID: USER },
    ),
  );
}

const demo = build('demo');
const edge = build('edge');
const accountId = (data: SeedData, name: string) =>
  data.accounts.find((a) => a.userId === USER && a.name === name)!.id;
const ledger = (data: SeedData, name: string) =>
  data.transactions.filter((t) => t.accountId === accountId(data, name));
const template = (name: string) =>
  demo.importTemplates.find((t) => t.name === name)!;
const DAY = 86_400_000;

/**
 * The candidates of an example file, read with a template of `demo`, and the
 * exact hash of each line of the file.
 */
async function candidates(file: string, name: string) {
  const { decimalSeparator, ...layout } = template(name);
  const sheet = await readExample(file, layout.delimiter);
  const { header, rows } = mapBankSheet(sheet, {
    ...layout,
    decimalSeparator: decimalSeparatorSchema.parse(decimalSeparator),
  });
  const hashOf = importHasher();
  return {
    header,
    rows: rows.map(candidateOf),
    hashes: rows.map((row) => ({
      line: row.line,
      hash: hashOf(candidateOf(row)),
    })),
  };
}

/** The lines of a file whose row an account already has, by the exact hash. */
const alreadyImported = (
  hashes: { line: number; hash: string }[],
  data: SeedData,
  account: string,
) => {
  const known = new Set(ledger(data, account).map((t) => t.importHash));
  return hashes.filter(({ hash }) => known.has(hash)).map(({ line }) => line);
};

/** The days from a transaction of the ledger to a row. */
const daysBetween = (
  row: ImportCandidate,
  t: SeedData['transactions'][number],
) => (toDbDate(row.date).getTime() - t.date.getTime()) / DAY;

describe('fineco-account.csv, the statement of "Checking"', async () => {
  const { header, rows, hashes } = await candidates(
    'fineco-account.csv',
    'Fineco account',
  );

  it('has the header that the "Fineco account" template recognises (IMP-16)', () => {
    expect(header).toEqual(template('Fineco account').header);
  });

  it.each([
    ['demo', demo],
    ['edge', edge],
  ])(
    'repeats five rows that the ledger of %s already has (IMP-8, IMP-19)',
    (_profile, data) => {
      expect(hashes.map(({ line }) => line)).toEqual([
        2, 3, 4, 5, 6, 7, 8, 9, 10,
      ]);
      // Two Esselunga, a Coop, the salary and the monthly fee; the others are new.
      expect(alreadyImported(hashes, data, 'Checking')).toEqual([
        2, 3, 4, 6, 8,
      ]);
    },
  );

  it('has a new row that a rule marks as a transfer (RUL-8), with no transaction of the same amount near it', () => {
    const index = rows.findIndex((r) => r.description.includes('GIROCONTO'));
    expect(hashes[index].line).toBe(7);
    const { matchWindowDays } = template('Fineco account');
    const near = ledger(demo, 'Checking').filter(
      (t) =>
        t.amount === rows[index].amount &&
        Math.abs(daysBetween(rows[index], t)) <= matchWindowDays,
    );
    expect(near).toEqual([]);
  });

  it('has a row a day after a manual entry of the same amount: a possible duplicate (IMP-6)', () => {
    const manual = ledger(edge, 'Checking').find((t) => t.notes === 'Fuel')!;
    expect(manual.importHash).toBeNull();
    expect(manual.bankId).toBeNull();
    const row = rows.find((r) => r.description === 'PAGAMENTO POS ENI 1234')!;
    expect(row.amount).toBe(manual.amount);
    expect(daysBetween(row, manual)).toBe(1);
  });

  it('has one row not booked yet: its status is not the booked value of the template (IMP-18)', () => {
    const { bookedValue } = template('Fineco account');
    expect(bookedValue).toBe('Contabilizzato');
    expect(rows.filter((r) => r.bookingStatus !== bookedValue)).toHaveLength(1);
  });

  it('has bank categories that the template maps (CAT-15)', () => {
    const mapped = demo.importTemplateMappings
      .filter((m) => m.templateId === template('Fineco account').id)
      .map((m) => m.bankCategory);
    const written = rows.flatMap(({ bankCategory }) => bankCategory ?? []);
    expect(new Set(written)).toEqual(new Set(['Spesa supermercato', 'Bar']));
    expect(mapped).toEqual(expect.arrayContaining(written));
  });
});

describe('fineco-card.csv, the statement of "Card" (signs flipped, IMP-5)', async () => {
  const { header, rows, hashes } = await candidates(
    'fineco-card.csv',
    'Fineco card',
  );
  const card = template('Fineco card');

  it('has the header of the "Fineco card" template (IMP-16) and the flipped sign', () => {
    expect(header).toEqual(card.header);
    expect(card.signConvention).toBe('SIGNED_FLIPPED');
    expect(rows.every(({ amount }) => amount < 0)).toBe(true);
  });

  it.each([
    ['demo', demo],
    ['edge', edge],
  ])(
    'repeats four purchases of the ledger of %s, which the card statement writes positive (IMP-8)',
    (_profile, data) => {
      expect(hashes.map(({ line }) => line)).toEqual([2, 3, 4, 5, 6]);
      expect(alreadyImported(hashes, data, 'Card')).toEqual([2, 3, 4, 5]);
    },
  );

  it('has a row 6 days after a manual entry: new within 3 days, a possible duplicate within 7 (IMP-21)', () => {
    const manual = ledger(edge, 'Card').find(
      (t) => t.notes === 'Entered by hand',
    )!;
    const row = rows.find((r) => r.amount === manual.amount)!;
    const gap = daysBetween(row, manual);
    expect(gap).toBe(6);
    expect(card.matchWindowDays).toBeLessThan(gap);
    expect(template('Fineco account').matchWindowDays).toBeGreaterThanOrEqual(
      gap,
    );
  });
});

describe('duplicates.csv (IMP-9)', async () => {
  const { header, rows, hashes } = await candidates(
    'duplicates.csv',
    'Fineco account',
  );

  it('has two identical rows, the ones `edge` has on "Checking" and `demo` has not', () => {
    expect(header).toEqual(template('Fineco account').header);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toEqual(rows[1]);
    expect(hashes[0].hash).not.toBe(hashes[1].hash);
    expect(alreadyImported(hashes, edge, 'Checking')).toEqual([2, 3]);
    expect(alreadyImported(hashes, demo, 'Checking')).toEqual([]);
  });
});
