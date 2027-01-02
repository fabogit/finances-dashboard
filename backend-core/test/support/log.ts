import { Logger } from '@nestjs/common';
import { format } from 'node:util';

const LEVELS = ['log', 'error', 'warn', 'debug', 'verbose', 'fatal'] as const;

/**
 * Collects everything the application writes from now on, until
 * `vi.restoreAllMocks()`: the lines of the logger at every level, and what
 * goes around it, to the console or straight to the standard streams.
 */
export function captureLog(): string[] {
  const lines: string[] = [];
  for (const level of LEVELS) {
    vi.spyOn(Logger.prototype, level).mockImplementation((...args) => {
      lines.push(format(...args));
    });
  }
  // Prisma writes its other levels with `console`, which Vitest keeps away
  // from the standard output.
  for (const method of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
      lines.push(format(...args));
    });
  }
  for (const stream of [process.stdout, process.stderr]) {
    vi.spyOn(stream, 'write').mockImplementation((chunk) => {
      lines.push(String(chunk));
      return true;
    });
  }
  return lines;
}
