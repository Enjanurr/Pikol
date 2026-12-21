import dotenv from 'dotenv';
import { createApp } from './app.js';
import { createPool } from './lib/db.js';
import { loadRuntimeEnv } from './lib/env.js';

dotenv.config({ path: new URL('../.env', import.meta.url) });

const config = loadRuntimeEnv();
const pool = createPool(config.databaseUrl);
const app = createApp({ pool, config });

const server = app.listen(config.port, () => {
  console.log(`Server listening on http://localhost:${config.port}`);
});

function shutdown(signal: string): void {
  console.log(`Received ${signal}, shutting down...`);
  server.close(() => {
    pool
      .end()
      .then(() => process.exit(0))
      .catch(() => process.exit(1));
  });
  server.closeAllConnections?.();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
