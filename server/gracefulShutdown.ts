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
      if (serverError) {
        // A failed drain is not proof that no handler can still use persistence.
        // Keep the store open and fail the process rather than closing beneath live work.
        logger.error('[Recursive Earth] HTTP drain failed; persistence remains open:', serverError);
        setExitCode(1);
        return;
      }
      try {
        store.close();
      } catch (error) {
        logger.error('[Recursive Earth] Native persistence close failed:', error);
        setExitCode(1);
        return;
      }
      logger.log('[Recursive Earth] HTTP requests drained and native persistence capabilities closed.');
    });
  };
  signals.once('SIGTERM', () => shutdown('SIGTERM'));
  signals.once('SIGINT', () => shutdown('SIGINT'));
}
