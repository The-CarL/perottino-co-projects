import { fileURLToPath } from 'node:url';
import { createArena } from './game/arena.mjs';
import { createIdentity } from './identity/index.mjs';
import { createApp } from './server/app.mjs';

const production = process.env.NODE_ENV === 'production';
const port = Number(process.env.PORT ?? 8080);
if (!Number.isSafeInteger(port) || port < 1 || port > 65535) throw new Error('Invalid port');
const origin = process.env.PUBLIC_ORIGIN ?? (production ? '' : `http://localhost:${port}`);
const trustedProxy = process.env.TRUST_ALB === '1';
const service = createIdentity({ origin, trustALB: trustedProxy });
const shapedSession = async req => {
  const result = await service.session(req);
  return result ? { kind: result.kind, subject: result.playerId, admin: result.isAdmin === true, profile: result.profile, raw: result } : null;
};
const identity = {
  handle: (req, res) => service.handle(req, res),
  getSession: shapedSession,
  addCareer: (playerId, delta) => service.recordMatch(playerId, delta),
  async loadConfig() {
    const { revision, config } = await service.getGameConfig();
    return config ? { revision, settings: config } : null;
  },
  async saveConfig(settings, before, actor) {
    const { revision, config } = await service.putGameConfig(actor.raw, before, settings);
    return { revision, settings: config };
  },
};
const app = await createApp({ arena: createArena(), identity, origin, production, trustAlb: trustedProxy, revision: process.env.RELEASE_SHA, metricNamespace: process.env.APP_METRICS_NAMESPACE, maxPlayers: Number(process.env.ARENA_MAX_PLAYERS ?? 24),
  publicDir: fileURLToPath(new URL('public/', import.meta.url)) });
app.server.listen(port, process.env.HOST || (production ? '0.0.0.0' : '127.0.0.1'), () => console.info(JSON.stringify({ event: 'arena.ready', port })));
for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => {
  const failSafe = setTimeout(() => process.exit(1), 12_000);
  app.close().then(() => { clearTimeout(failSafe); process.exit(0); }).catch(() => process.exit(1));
});
