import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

const tokenPattern = /^[a-f0-9]{64}$/;
const lifetime = 7 * 24 * 60 * 60;
const hash = (token: string) => createHash('sha256').update(token).digest();
export class Access {
  private readonly invites: { digest: Buffer; player: string }[];
  constructor(tokens: string[], private readonly sessionKey: string, private readonly secure: boolean) {
    if (!tokenPattern.test(sessionKey) || tokens.length < 1 || new Set(tokens).size !== tokens.length || tokens.some(t => !tokenPattern.test(t) || t === sessionKey)) {
      throw new Error('Configure distinct 32-byte hex invite tokens and a separate session key');
    }
    this.invites = tokens.map(token => ({ digest: hash(token), player: createHmac('sha256', sessionKey).update(`player:${token}`).digest('hex') }));
  }
  private sign(value: string) { return createHmac('sha256', this.sessionKey).update(`session:${value}`).digest(); }
  issue(token: unknown) {
    if (typeof token !== 'string' || !tokenPattern.test(token)) return null;
    const digest = hash(token);
    const player = this.invites.find(entry => timingSafeEqual(entry.digest, digest))?.player;
    if (!player) return null;
    const value = `${player}.${Math.floor(Date.now() / 1000) + lifetime}`;
    return `plot_session=${value}.${this.sign(value).toString('hex')}; Path=/; Max-Age=${lifetime}; HttpOnly; SameSite=Strict${this.secure ? '; Secure' : ''}`;
  }
  player(cookie: string | undefined) {
    const value = cookie?.split(';').map(part => part.trim()).find(part => part.startsWith('plot_session='));
    const match = /^plot_session=([a-f0-9]{64})\.(\d{1,12})\.([a-f0-9]{64})$/.exec(value ?? '');
    if (!match) return null;
    const [, player, expiry, signature] = match;
    if (Number(expiry) <= Date.now() / 1000 || !timingSafeEqual(this.sign(`${player}.${expiry}`), Buffer.from(signature!, 'hex'))) return null;
    return this.invites.some(entry => entry.player === player) ? player! : null;
  }
}
