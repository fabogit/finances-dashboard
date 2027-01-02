import request from 'supertest';
import { MISSING_ID } from './support/ids.js';
import {
  createLedgerApp,
  LedgerApp,
  resetWithFixedUser,
} from './support/ledger.js';
import { captureLog } from './support/log.js';

/** A text of the bank, or of the user, that would stand out in the log. */
const SECRET = 'Zanzibar holidays';
/** An amount no column can hold: the error of the database cites it. */
const HUGE_AMOUNT = 98765432109876;

// A message can hold a name, a balance or a text of the bank, and the log is
// kept by `docker logs`: the log of an error has no message (D-171).
describe('The log of the errors (E2E)', () => {
  let ledger: LedgerApp;

  beforeAll(async () => {
    ledger = await createLedgerApp(new Date('2026-11-10T10:00:00Z'));
  });

  beforeEach(async () => {
    await resetWithFixedUser(ledger.db);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await ledger.app.close();
    await ledger.db.$disconnect();
  });

  const post = (url: string, body: string | object) =>
    request(ledger.server)
      .post(url)
      .set('Content-Type', 'application/json')
      .send(body);

  const createAccount = async (): Promise<string> => {
    const res = await post('/api/v1/accounts', {
      name: SECRET,
      type: 'CHECKING',
      isOnBudget: true,
      startingBalance: { amount: 0, date: '2026-01-01' },
    }).expect(201);
    return (res.body as { id: string }).id;
  };

  it('should have no name of a closed account, which the answer has', async () => {
    const accountId = await createAccount();
    await ledger.db.account.update({
      where: { id: accountId },
      data: { closedAt: new Date('2026-11-09T10:00:00Z') },
    });
    const lines = captureLog();

    const res = await post('/api/v1/transactions', {
      accountId,
      date: '2026-11-05',
      amount: -100,
    }).expect(409);

    expect((res.body as { message: string }).message).toContain(SECRET);
    expect(lines).toContain('409 ACCOUNT_CLOSED POST /api/v1/transactions');
    expect(lines.join('\n')).not.toContain(SECRET);
  });

  it('should have no piece of a malformed body', async () => {
    const lines = captureLog();

    await post('/api/v1/test/echo', `{"notes": ${SECRET}}`).expect(400);

    expect(lines).toContain('400 Bad Request POST /api/v1/test/echo');
    expect(lines.join('\n')).not.toContain('Zanz');
  });

  it('should have no query string', async () => {
    const lines = captureLog();

    await request(ledger.server)
      .get('/api/v1/nothing')
      .query({ text: SECRET })
      .expect(404);

    expect(lines).toContain('404 Not Found GET /api/v1/nothing');
    expect(lines.join('\n')).not.toContain('Zanz');
  });

  it('should have no value of a query that Prisma refuses', async () => {
    const lines = captureLog();

    const res = await post('/api/v1/test/rows/payee', {
      name: SECRET,
      noSuchField: SECRET,
    }).expect(500);

    expect(res.body).toMatchObject({ message: 'Internal server error' });
    const log = lines.join('\n');
    expect(log).toMatch(
      /^500 INTERNAL_ERROR POST \/api\/v1\/test\/rows\/payee PrismaClientValidationError {1,}at /m,
    );
    expect(log).not.toContain(SECRET);
  });

  it('should have the constraint of a refused write, which the answer has not', async () => {
    const accountId = await createAccount();
    const lines = captureLog();

    const res = await post('/api/v1/test/rows/transaction', {
      accountId,
      kind: 'REGULAR',
      date: '2026-11-05T00:00:00.000Z',
      amount: -100,
      notes: SECRET,
      payeeId: MISSING_ID,
    }).expect(409);

    expect(res.text).not.toContain('fkey');
    const log = lines.join('\n');
    expect(log).toContain(
      '409 DB_FOREIGN_KEY POST /api/v1/test/rows/transaction PrismaClientKnownRequestError P2003 23503 ForeignKeyConstraintViolation table=Transaction constraint=Transaction_userId_payeeId_fkey',
    );
    expect(log).not.toContain(SECRET);
  });

  it('should have the codes of an error of the database, and not the value it cites', async () => {
    const accountId = await createAccount();
    const lines = captureLog();

    await post('/api/v1/test/rows/transaction', {
      accountId,
      kind: 'REGULAR',
      date: '2026-11-05T00:00:00.000Z',
      amount: HUGE_AMOUNT,
      notes: SECRET,
    }).expect(500);

    const log = lines.join('\n');
    expect(log).toMatch(
      /^500 INTERNAL_ERROR POST \/api\/v1\/test\/rows\/transaction PrismaClientKnownRequestError P\d{4} 22003 ValueOutOfRange table=Transaction +at /m,
    );
    expect(log).not.toContain(SECRET);
    expect(log).not.toContain(String(HUGE_AMOUNT));
  });
});
