import type { App } from './build-app.js';
import type { Config } from './config.js';

const SHUTDOWN_TIMEOUT_MS = 10_000;

/** Starts listening and shuts down cleanly: finish open requests, then close connections. */
export async function run(app: App, config: Pick<Config, 'HOST' | 'PORT'>): Promise<void> {
  let stopping = false;
  const stop = (signal: string) => {
    if (stopping) return;
    stopping = true;
    app.log.info({ signal }, 'shutting down');
    const timer = setTimeout(() => {
      app.log.error('shutdown took too long');
      process.exit(1);
    }, SHUTDOWN_TIMEOUT_MS);
    timer.unref();
    app.close().catch((err: unknown) => {
      app.log.error({ err }, 'shutdown failed');
      process.exitCode = 1;
    });
  };
  process.on('SIGTERM', () => stop('SIGTERM'));
  process.on('SIGINT', () => stop('SIGINT'));
  await app.listen({ host: config.HOST, port: config.PORT });
}

/** Prints a start-up failure without a stack trace full of noise, then exits. */
export function exitOnStartupError(err: unknown): never {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
}
