import { candidateOf, readExample } from '../../test/support/bank-files.js';
import { testId } from '../../test/support/ids.js';
import { fromDbDate, toDbDate } from '../common/calendar-date.js';
import { decimalSeparatorSchema } from '../modules/import-templates/dto/import-template-fields.js';
import type { ImportCandidate } from '../modules/imports/file/import-row.js';
import { mapBankSheet } from '../modules/imports/file/map-bank-sheet.js';
import { parseArgs } from './args.js';
import { FIXTURE_TODAY } from './constants.js';
import type { SeedData } from './data.js';
import { buildProfile } from './profiles/index.js';

/*
 * Three of the example bank files of the import (test/fixtures/bank-files),
 * those with the layout of the templates of `demo`, have fixed dates, while
 * the profiles are built for a day. They match `demo` and `edge` only for
 * FIXTURE_TODAY, seed 1 and 12 months, and this test says where they do: the
 * rows that are already in the seeded ledger, the ones that are new, and the
 * two that exercise IMP-9 and IMP-21. The other example files are read in
 * modules/imports/file/example-files.spec.ts.
 *
 * [TECHNICAL DEBT] The seeded rows have the hash of import-hash.ts, not the
 * one of D-86: #192 aligns them, and this test then compares the hashes.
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

/** The candidates of an example file, read with a template of `demo`. */
async function candidates(file: string, name: string) {
  const { decimalSeparator, ...layout } = template(name);
  const sheet = await readExample(file, layout.delimiter);
  const { header, rows } = mapBankSheet(sheet, {
    ...layout,
    decimalSeparator: decimalSeparatorSchema.parse(decimalSeparator),
  });
  return { header, rows: rows.map(candidateOf) };
}

/** Whether a row is a transaction of the ledger, as the exact hash sees it. */
const isSame = (row: ImportCandidate, t: SeedData['transactions'][number]) =>
  fromDbDate(t.date) === row.date &&
  t.amount === row.amount &&
  t.description === row.description;

/** The days from a transaction of the ledger to a row. */
const daysBetween = (
  row: ImportCandidate,
  t: SeedData['transactions'][number],
) => (toDbDate(row.date).getTime() - t.date.getTime()) / DAY;

describe('fineco-account.csv, the statement of "Checking"', async () => {
  const { header, rows } = await candidates(
    'fineco-account.csv',
    'Fineco account',
  );
  const known = ledger(demo, 'Checking');

  it('has the header that the "Fineco account" template recognises (IMP-16)', () => {
    expect(header).toEqual(template('Fineco account').header);
  });

  it('repeats rows that the demo ledger already has, to be shown as already imported (IMP-8, IMP-19)', () => {
    const already = rows.filter((row) => known.some((t) => isSame(row, t)));
    expect(already.length).toBeGreaterThanOrEqual(5);
  });

  it('has rows that are new, among them the one a rule marks as a transfer (RUL-8)', () => {
    const fresh = rows.filter(
      (row) =>
        !known.some(
          (t) => fromDbDate(t.date) === row.date && t.amount === row.amount,
        ),
    );
    expect(fresh.length).toBeGreaterThanOrEqual(2);
    expect(fresh.some((r) => r.description.includes('GIROCONTO'))).toBe(true);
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
  const { header, rows } = await candidates('fineco-card.csv', 'Fineco card');
  const card = template('Fineco card');

  it('has the header of the "Fineco card" template (IMP-16) and the flipped sign', () => {
    expect(header).toEqual(card.header);
    expect(card.signConvention).toBe('SIGNED_FLIPPED');
    expect(rows.every(({ amount }) => amount < 0)).toBe(true);
  });

  it('repeats purchases of the demo ledger, which the card statement writes positive', () => {
    const known = ledger(demo, 'Card');
    const already = rows.filter((row) => known.some((t) => isSame(row, t)));
    expect(already.length).toBeGreaterThanOrEqual(4);
  });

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
  const { header, rows } = await candidates('duplicates.csv', 'Fineco account');

  it('has two identical rows, the ones `edge` has on "Checking"', () => {
    expect(header).toEqual(template('Fineco account').header);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toEqual(rows[1]);
    const twins = ledger(edge, 'Checking').filter(
      (t) => t.description === rows[0].description,
    );
    expect(twins).toHaveLength(2);
    for (const twin of twins) expect(isSame(rows[0], twin)).toBe(true);
  });
});
