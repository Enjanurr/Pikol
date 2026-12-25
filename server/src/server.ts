import dotenv from 'dotenv';
import { createApp } from './app.js';
import { createPool } from './lib/db.js';
import { loadRuntimeEnv } from './lib/env.js';
import { getMissingProofStorageEnvVars } from './lib/storage.js';
import { runSweep } from './modules/jobs/sweep.js';

dotenv.config({ path: new URL('../.env', import.meta.url) });

const config = loadRuntimeEnv();
const pool = createPool(config.databaseUrl);
const app = createApp({ pool, config });

const server = app.listen(config.port, () => {
  console.log(`Server listening on http://localhost:${config.port}`);
  const missingStorage = getMissingProofStorageEnvVars(config);
  if (missingStorage.length > 0) {
    console.warn(
      `[startup] Payment proof storage is not configured — missing server/.env setting(s): ${missingStorage.join(', ')}`,
    );
  } else {
    console.log(
      `[startup] Payment proof storage configured (bucket=${config.supabaseStorageBucket}).`,
    );
  }
  // Best-effort catch-up sweep on boot; reads and transitions stay DB-time safe even if this fails.
  void runSweep(pool)
    .then((result) => {
      if (result.expiredCount > 0 || result.completedCount > 0) {
        console.log(
          `[startup-sweep] expired=${result.expiredCount} completed=${result.completedCount}`,
        );
      }
    })
    .catch((err: unknown) => {
      const message = err instanceof Error ? err.message : 'failed';
      console.error(`[startup-sweep] ${message}`);
    });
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
