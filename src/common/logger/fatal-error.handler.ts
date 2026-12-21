import { Logger } from '@nestjs/common';
import { LoggerService } from './logger.service';

let appLogger: LoggerService | undefined;
let exiting = false;

/** Route fatal errors through the application logger once it is available. */
export function setFatalErrorLogger(logger: LoggerService): void {
  appLogger = logger;
}

/** Log an unrecoverable error, wait for the logs to be written, then exit. */
export async function exitOnFatalError(
  event: string,
  reason: unknown,
): Promise<void> {
  if (exiting) return;
  exiting = true;

  try {
    const error = reason instanceof Error ? reason : new Error(String(reason));
    if (appLogger) {
      appLogger.error(event, error);
      await appLogger.flush();
    } else {
      new Logger('Process').error(`${event}: ${error.message}`, error.stack);
    }
  } finally {
    process.exit(1);
  }
}

export function installFatalErrorHandlers(): void {
  process.on(
    'uncaughtException',
    (error) => void exitOnFatalError('Uncaught exception', error),
  );
  process.on(
    'unhandledRejection',
    (reason) => void exitOnFatalError('Unhandled promise rejection', reason),
  );
}
