import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { NestNodeApplication } from '@nestjs/platform-node';
import { PrismaClient, TransactionKind } from '@prisma/client';
import { Server } from 'http';
import { ClsService } from 'nestjs-cls';
import { Clock, FixedClock } from '../../src/common/clock.js';
import { toDbDate } from '../../src/common/calendar-date.js';
import { PrismaService } from '../../src/prisma/prisma.service.js';
import { RequestContext } from '../../src/request-context/request-context.js';
import { createApp } from '../create-app.js';
import { createTestPrisma, resetDatabase } from './database.js';
import { TestAppModule } from './test-app.module.js';

/** The user every request runs as until authentication (D-48), from `.env.test`. */
export const FIXED_USER_ID = process.env.FIXED_USER_ID ?? '';

/**
 * The application of a test of the ledger: the real one, with the test
 * routes and a clock fixed at `now`, so that "today" is what the example
 * says (BAL-10). `db` is an unscoped client on the test database, for setup.
 */
export interface LedgerApp {
  app: INestApplication;
  server: Server;
  clock: FixedClock;
  db: PrismaClient;
  prisma: PrismaService;
  cls: ClsService<RequestContext>;
}

export async function createLedgerApp(now: Date): Promise<LedgerApp> {
  const clock = new FixedClock(now);
  const moduleFixture = await Test.createTestingModule({
    imports: [TestAppModule],
  })
    .overrideProvider(Clock)
    .useValue(clock)
    .compile();
  const app: NestNodeApplication = await createApp(moduleFixture);
  return {
    app,
    server: app.getHttpServer(),
    clock,
    db: createTestPrisma(),
    prisma: app.get(PrismaService),
    cls: app.get(ClsService),
  };
}

/**
 * Empties the database and creates the fixed user, with the default time
 * zone `Europe/Rome` unless one is given; answers its id.
 */
export async function resetWithFixedUser(
  db: PrismaClient,
  timeZone?: string,
): Promise<string> {
  await resetDatabase(db);
  await db.user.create({ data: { id: FIXED_USER_ID, timeZone } });
  return FIXED_USER_ID;
}

/** A transaction written at the data level, as #74 and #93 will through the API. */
export interface LedgerRow {
  accountId: string;
  date: string;
  amount: number;
  kind?: TransactionKind;
}

/**
 * Writes a transaction through the scoped client as `userId` (the fixed user
 * by default): the examples that need transactions only #74 or #93 can
 * create write them here (BAL-1, BAL-7, BAL-10). Answers its id.
 */
export async function writeTransaction(
  ledger: LedgerApp,
  row: LedgerRow,
  userId: string = FIXED_USER_ID,
): Promise<string> {
  return ledger.cls.runWith({ userId }, async () => {
    const created = await ledger.prisma.transaction.create({
      data: {
        userId,
        accountId: row.accountId,
        kind: row.kind ?? 'REGULAR',
        date: toDbDate(row.date),
        amount: row.amount,
      },
    });
    return created.id;
  });
}

/** Runs `fn` as `userId` through the scoped client, awaiting inside the context. */
export function asUser<T>(
  ledger: LedgerApp,
  userId: string,
  fn: (prisma: PrismaService) => Promise<T>,
): Promise<T> {
  return ledger.cls.runWith({ userId }, async () => await fn(ledger.prisma));
}
