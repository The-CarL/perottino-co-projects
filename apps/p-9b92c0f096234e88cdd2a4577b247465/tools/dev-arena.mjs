// Guest-only loopback simulation for quick client iteration. No AWS, no API
// identity fixtures, no arbitrary host binding. Do not deploy this script.
import { fileURLToPath } from 'node:url';
import { createArena } from '../game/arena.mjs';
import { createApp } from '../server/app.mjs';
const port = Number(process.env.PORT ?? 8080);
const bots = Number(process.env.DEV_BOTS ?? 6);
const origin = `http://127.0.0.1:${port}`;
const arena = createArena({ config: { botCount: bots } });
const identity = { loadConfig: async () => null, getSession: async () => null, handle: async () => false };
const app = await createApp({ arena, identity, origin, publicDir: fileURLToPath(new URL('../public/', import.meta.url)), revision: process.env.RELEASE_SHA });
app.server.listen(port, '127.0.0.1', () => console.info(`Guest-only Iron Meridian development arena: ${origin}`));
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => void app.close());
