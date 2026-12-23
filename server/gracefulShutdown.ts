export interface GracefulShutdownServer {
  close(callback: (error?: Error) => void): unknown;
}

export interface GracefulShutdownSignals {
  once(signal: 'SIGTERM' | 'SIGINT', listener: () => void): unknown;
}

export interface GracefulShutdownStore {
  close(): void;
}

export interface GracefulShutdownLogger {
  log(message: string): void;
  error(message: string, error: unknown): void;
}

export function registerGracefulShutdown(
  server: GracefulShutdownServer,
  store: GracefulShutdownStore,
  signals: GracefulShutdownSignals = process,
  logger: GracefulShutdownLogger = console,
  setExitCode: (code: number) => void = (code) => { process.exitCode = code; },
): void {
  let shutdownStarted = false;
  const shutdown = (signal: 'SIGTERM' | 'SIGINT'): void => {
    if (shutdownStarted) return;
    shutdownStarted = true;
    logger.log(`[Recursive Earth] ${signal} received; draining HTTP requests before closing persistence.`);
    server.close((serverError?: Error) => {
      let closeError: unknown = serverError;
      try {
        store.close();
      } catch (error) {
        closeError = closeError
          ? new AggregateError([closeError, error], 'HTTP drain and store close both failed.')
          : error;
      }
      if (closeError) {
        logger.error('[Recursive Earth] Graceful shutdown failed:', closeError);
        setExitCode(1);
      } else {
        logger.log('[Recursive Earth] HTTP requests drained and native persistence capabilities closed.');
      }
    });
  };
  signals.once('SIGTERM', () => shutdown('SIGTERM'));
  signals.once('SIGINT', () => shutdown('SIGINT'));
}
