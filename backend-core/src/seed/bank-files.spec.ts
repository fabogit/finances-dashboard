import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from './args.js';
import { FIXTURE_TODAY } from './constants.js';
import type { SeedData } from './data.js';
import { parseIsoDate } from './dates.js';
import { buildProfile } from './profiles/index.js';
import { testId } from '../../test/support/ids.js';

/*
 * The example bank files of the import's end-to-end tests (test/fixtures/
 * bank-files) have fixed dates, while the profiles are built for a day. They
 * match `demo` and `edge` only for FIXTURE_TODAY, seed 1 and 12 months, and
 * this test says where they do: the rows that are already in the seeded
 * ledger, the ones that are new, and the two that exercise IMP-9 and IMP-21.
 *
 * [TECHNICAL DEBT] The minimal reader below is not the import's parser, which
 * is #190's; the hash of D-86 is #192's. This test then uses them.
 */

const USER = testId('user');
const DIR = resolve(import.meta.dirname, '../../test/fixtures/bank-files');

interface Row {
  date: Date;
  description: string;
  /** In cents, as the file writes it: before the template's sign convention. */
  amount: number;
  bankCategory: string;
  status: string;
}

function readCsv(name: string): { header: string; rows: Row[] } {
  const [header, ...lines] = readFileSync(resolve(DIR, name), 'utf8')
    .split('\n')
    .filter((line) => line !== '');
  const rows = lines.map((line) => {
    const [date, description, amount, bankCategory, status] = line.split(';');
    const [dd, mm, yyyy] = date.split('/');
    return {
      date: parseIsoDate(`${yyyy}-${mm}-${dd}`),
      description: description,
      amount: Math.round(Number(amount.replace(',', '.')) * 100),
      bankCategory: bankCategory ?? '',
      status: status ?? '',
    };
  });
  return { header: header, rows };
}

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

describe('fineco-account.csv, the statement of "Checking"', () => {
  const { header, rows } = readCsv('fineco-account.csv');
  const known = ledger(demo, 'Checking');

  it('has the header that the "Fineco account" template recognises (IMP-16)', () => {
    expect(header.split(';')).toEqual(template('Fineco account').header);
  });

  it('repeats rows that the demo ledger already has, to be shown as already imported (IMP-8, IMP-19)', () => {
    const already = rows.filter((row) =>
      known.some(
        (t) =>
          t.date.getTime() === row.date.getTime() &&
          t.amount === row.amount &&
          t.description === row.description,
      ),
    );
    expect(already.length).toBeGreaterThanOrEqual(5);
  });

  it('has rows that are new, among them the one a rule marks as a transfer (RUL-8)', () => {
    const fresh = rows.filter(
      (row) =>
        !known.some(
          (t) =>
            t.date.getTime() === row.date.getTime() && t.amount === row.amount,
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
    expect((row.date.getTime() - manual.date.getTime()) / DAY).toBe(1);
  });

  it('has one row not booked yet: its status is not the booked value of the template (IMP-18)', () => {
    const { bookedValue } = template('Fineco account');
    expect(bookedValue).toBe('Contabilizzato');
    expect(rows.filter((r) => r.status !== bookedValue)).toHaveLength(1);
  });

  it('maps its bank categories as the template does (CAT-15)', () => {
    const mapped = new Set(
      demo.importTemplateMappings
        .filter((m) => m.templateId === template('Fineco account').id)
        .map((m) => m.bankCategory),
    );
    expect(mapped.has('Spesa supermercato')).toBe(true);
    expect(mapped.has('Bar')).toBe(true);
  });
});

describe('fineco-card.csv, the statement of "Card" (signs flipped, IMP-5)', () => {
  const { header, rows } = readCsv('fineco-card.csv');
  const card = template('Fineco card');

  it('has the header of the "Fineco card" template (IMP-16) and the flipped sign', () => {
    expect(header.split(';')).toEqual(card.header);
    expect(card.signConvention).toBe('SIGNED_FLIPPED');
  });

  it('repeats purchases of the demo ledger, with the sign the card statement gives (positive)', () => {
    const known = ledger(demo, 'Card');
    const already = rows.filter((row) =>
      known.some(
        (t) =>
          t.date.getTime() === row.date.getTime() &&
          t.amount === -row.amount &&
          t.description === row.description,
      ),
    );
    expect(already.length).toBeGreaterThanOrEqual(4);
  });

  it('has a row 6 days after a manual entry: new within 3 days, a possible duplicate within 7 (IMP-21)', () => {
    const manual = ledger(edge, 'Card').find(
      (t) => t.notes === 'Entered by hand',
    )!;
    const row = rows.find((r) => r.amount === -manual.amount)!;
    const gap = (row.date.getTime() - manual.date.getTime()) / DAY;
    expect(gap).toBe(6);
    expect(card.matchWindowDays).toBeLessThan(gap);
    expect(template('Fineco account').matchWindowDays).toBeGreaterThanOrEqual(
      gap,
    );
  });
});

describe('duplicates.csv (IMP-9)', () => {
  const { header, rows } = readCsv('duplicates.csv');

  it('has two identical rows, the ones `edge` has on "Checking"', () => {
    expect(header.split(';')).toEqual(template('Fineco account').header);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toEqual(rows[1]);
    const twins = ledger(edge, 'Checking').filter(
      (t) => t.description === rows[0].description,
    );
    expect(twins).toHaveLength(2);
    for (const t of twins) {
      expect(t.date).toEqual(rows[0].date);
      expect(t.amount).toBe(rows[0].amount);
    }
  });
});
