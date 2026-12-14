import { createGameServer } from './server.js';

const port = Number(process.env.PORT ?? '3000');
const game = createGameServer({
  origin: process.env.PLOT_ORIGIN ?? `http://127.0.0.1:${port}`,
  sessionKey: process.env.PLOT_SESSION_KEY ?? '',
  invites: (process.env.PLOT_INVITES ?? '').split(','),
  db: process.env.PLOT_DB ?? 'plot.sqlite',
});
game.server.listen(port, '127.0.0.1', () => console.log(`Game backend listening on loopback port ${port}`));
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => { void game.close(); });
