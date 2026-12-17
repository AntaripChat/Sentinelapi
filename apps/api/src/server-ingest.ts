/** Telemetry intake. A separate process, so a burst of events cannot slow the dashboard. */
import { createIngest } from './create-ingest.js';
import { loadIngestConfig } from './platform/config.js';
import { exitOnStartupError, run } from './platform/run.js';

async function main(): Promise<void> {
  const config = loadIngestConfig(process.env);
  await run(await createIngest(config), config);
}

main().catch(exitOnStartupError);
