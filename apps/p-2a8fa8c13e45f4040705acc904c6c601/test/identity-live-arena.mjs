import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { WebSocket } from 'ws';

export async function withArena(origin, cookie, expected, run) {
  const ws = new WebSocket(origin.replace(/^http/, 'ws') + '/play', {
    headers: { Origin: origin, Cookie: cookie }, handshakeTimeout: 4500,
  });
  let id;
  let timer;
  const { promise: joined, resolve: joinedOK, reject: joinFailed } = Promise.withResolvers();
  const { promise: fired, resolve: fireOK } = Promise.withResolvers();
  const { promise: closed, resolve: closeOK } = Promise.withResolvers();
  ws.on('error', joinFailed); // Also consume late socket errors without exposing headers.
  ws.on('close', (code, reason) => {
    joinFailed(Error('Authenticated game socket closed before joining'));
    closeOK([code, reason.toString()]);
  });
  ws.on('message', (body) => {
    let msg;
    try { msg = JSON.parse(body); }
    catch { joinFailed(Error('Invalid game packet')); return; }
    if (msg.type === 'welcome') id = msg.id;
    if (msg.type !== 'state' || !id) return;
    const tank = msg.players?.find((p) => p.id === id);
    if (tank?.name === expected.name && tank.skin === expected.skin && tank.alive) joinedOK(tank.a);
    if (msg.shots?.some((shot) => shot.owner === id) ||
        msg.events?.some((event) => event.kind === 'fire' && event.actor === id)) fireOK();
  });
  async function bounded(promise, ms, message) {
    const timeout = new AbortController();
    try {
      return await Promise.race([promise, delay(ms, undefined, { signal: timeout.signal }).then(() => { throw Error(message); })]);
    } finally { timeout.abort(); }
  }
  try {
    timer = setTimeout(() => joinFailed(Error('Authenticated battlefield state did not arrive')), 6500);
    const aim = await joined;
    clearTimeout(timer);
    return await run({
      async fire() {
        ws.send(JSON.stringify({ type: 'input', seq: 1, mx: 0, my: 0, aim: aim ?? 0, fire: true }));
        await bounded(fired, 2500, 'Authoritative shot did not arrive');
        ws.send(JSON.stringify({ type: 'input', seq: 2, mx: 0, my: 0, aim: aim ?? 0, fire: false }));
      },
      async verifyFenced() {
        const [code, reason] = await bounded(closed, 6000, 'Socket did not fence promptly');
        assert.ok(code === 1000 && reason === 'Signed out', 'Expected server-side session fence');
      },
    });
  } finally {
    clearTimeout(timer);
    ws.terminate();
  }
}

export async function verifyReplacement({ origin, cookie, independent, appearance, read, replace }) {
  const before = (await read(cookie)).progress.shots;
  const connectedAfter = performance.now();
  await withArena(origin, cookie, appearance, async ({ fire, verifyFenced }) => {
    await fire();
    assert.ok((await read(cookie)).progress.shots === before, 'Authoritative shot already flushed');
    const replacement = await replace();
    assert.ok(performance.now() - connectedAfter < 11_000, 'Replacement exceeded the progress flush window');
    assert.ok(replacement.cookie && replacement.cookie !== cookie);
    assert.ok(replacement.account.progress.shots > before, 'Replacement response lacks the just-drained shot');
    await verifyFenced();
    assert.equal(await read(cookie), null);
    for (const active of [replacement.cookie, independent]) {
      const durable = await read(active);
      assert.ok(durable?.id === replacement.account.id);
      assert.equal(durable.progress.shots, replacement.account.progress.shots);
    }
  });
}
