import { Logger } from '@nestjs/common';
import request from 'supertest';
import {
  createLedgerApp,
  FIXED_USER_ID,
  LedgerApp,
  resetWithFixedUser,
} from './support/ledger.js';

/** Values that would stand out in a log line, one for each kind of field. */
const NAME = 'Zanzibar holidays';
const NOTE = 'Dinner with Quetzalcoatl';
const AMOUNT = -98765432;

const LEVELS = ['log', 'error', 'warn', 'debug', 'verbose', 'fatal'] as const;

// The parameters of a query are the user's data, and the log is kept by
// `docker logs` (D-156).
describe('The query log (E2E)', () => {
  let ledger: LedgerApp;

  beforeAll(async () => {
    ledger = await createLedgerApp(new Date('2026-11-10T10:00:00Z'));
    await resetWithFixedUser(ledger.db);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await ledger.app.close();
    await ledger.db.$disconnect();
  });

  it('should have the text and the duration of a query, never a parameter', async () => {
    const lines: string[] = [];
    for (const level of LEVELS) {
      vi.spyOn(Logger.prototype, level).mockImplementation((...args) => {
        lines.push(args.map(String).join(' '));
      });
    }
    // Prisma writes its other levels with `console`, which Vitest keeps away
    // from the standard output.
    for (const method of ['log', 'info', 'warn', 'error', 'debug'] as const) {
      vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
        lines.push(args.map(String).join(' '));
      });
    }
    for (const stream of [process.stdout, process.stderr]) {
      vi.spyOn(stream, 'write').mockImplementation((chunk) => {
        lines.push(String(chunk));
        return true;
      });
    }

    const create = async (url: string, body: object): Promise<string> => {
      const res = await request(ledger.server).post(url).send(body).expect(201);
      return (res.body as { id: string }).id;
    };
    const accountId = await create('/api/v1/accounts', {
      name: NAME,
      type: 'CHECKING',
      isOnBudget: true,
      startingBalance: { amount: 0, date: '2026-01-01' },
    });
    await create('/api/v1/transactions', {
      accountId,
      date: '2026-11-05',
      amount: AMOUNT,
      notes: NOTE,
    });
    // A raw query too
    await request(ledger.server)
      .get(`/api/v1/accounts/${accountId}/balance`)
      .expect(200);

    const log = lines.join('\n');
    expect(log).toMatch(/Query: INSERT INTO [^\n]*"Transaction"/);
    expect(log).toMatch(/Duration: \d+(\.\d+)?ms/);
    for (const value of [
      NAME,
      NOTE,
      String(AMOUNT),
      accountId,
      FIXED_USER_ID,
    ]) {
      expect(log).not.toContain(value);
    }
  });
});
