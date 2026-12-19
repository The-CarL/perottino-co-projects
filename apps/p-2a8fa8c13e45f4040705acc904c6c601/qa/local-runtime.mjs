import { parseArgs } from 'node:util';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { once } from 'node:events';
import { humanSafeError, requireCheck } from './support.mjs';

const { values } = parseArgs({ options: {
  app: { type: 'string' }, port: { type: 'string', default: '8181' },
  bots: { type: 'string', default: '0' }, revision: { type: 'string', default: 'loopback-fixture' },
} });

async function run() {
  const port = Number(values.port), botCount = Number(values.bots);
  requireCheck(Number.isInteger(port) && port >= 1024 && port <= 65535, 'Supply a non-privileged port');
  requireCheck(Number.isInteger(botCount) && botCount >= 0 && botCount <= 20, 'Supply a supported bot count');
  requireCheck(values.revision === 'loopback-fixture' || /^[0-9a-f]{7,40}$/i.test(values.revision), 'Invalid local revision label');
  const appFile = values.app ? pathToFileURL(resolve(values.app)).href : new URL('../app.mjs', import.meta.url).href;
  const { createApplication } = await import(appFile);
  const origin = `http://127.0.0.1:${port}`;
  const app = await createApplication({ origin, revision: values.revision, telemetry: false,
    async identityFactory({ defaults }) {
      const config = Object.freeze({ ...defaults, botCount });
      return { config: () => config, sessionFor: async () => null, onStats: async () => {}, handle: async () => false };
    },
  });
  try {
    app.server.listen(port, '127.0.0.1');
    await once(app.server, 'listening');
  } catch (error) { await app.close(); throw error; }
  process.stdout.write(`LOOPBACK app HTTP + real game; identity deliberately disabled; ${origin}; ${botCount} bots.\n`);
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => void app.close());
}

run().catch((error) => { process.stderr.write(`${humanSafeError(error)}\n`); process.exitCode = 1; });
