/** Dashboard API. */
import { createApi } from './create-api.js';
import { loadApiConfig } from './platform/config.js';
import { exitOnStartupError, run } from './platform/run.js';

async function main(): Promise<void> {
  const config = loadApiConfig(process.env);
  await run(await createApi(config), config);
}

main().catch(exitOnStartupError);
