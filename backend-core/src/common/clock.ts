import { Global, Module } from '@nestjs/common';

/**
 * Where the application reads the current instant: "today" for a user is the
 * date of this instant in their time zone (D-30). An injection token, so that
 * a test fixes the instant with `overrideProvider(Clock)` instead of faking
 * `Date` for the whole process.
 */
export abstract class Clock {
  abstract now(): Date;
}

/** The system time. */
export class SystemClock extends Clock {
  now(): Date {
    return new Date();
  }
}

/** A clock that stays at the instant it is given, until it is moved. */
export class FixedClock extends Clock {
  private instant: Date;

  constructor(instant: Date) {
    super();
    this.instant = new Date(instant);
  }

  now(): Date {
    return new Date(this.instant);
  }

  set(instant: Date): void {
    this.instant = new Date(instant);
  }
}

/** Provides `Clock` to every module, as the system time. */
@Global()
@Module({
  providers: [{ provide: Clock, useClass: SystemClock }],
  exports: [Clock],
})
export class ClockModule {}
