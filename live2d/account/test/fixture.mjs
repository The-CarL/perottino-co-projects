import { ProviderError } from '../provider.mjs';

// Deliberately in-memory. Models store promises for route tests; not deployment evidence.
export function fixtureStore() {
  const flows = new Map(), sessions = new Map(), profiles = new Map(), deposits = new Map();
  const profile = owner => profiles.get(owner) ?? { displayName: null, appearance: null, lifetimeLightBanked: 0 };
  return {
    flows, sessions,
    async putFlow(key, flow) { if (flows.has(key)) throw new Error('duplicate'); flows.set(key, flow); },
    async takeFlow(key, now) {
      const flow = flows.get(key);
      if (!flow || flow.expiresAt <= now) return null;
      flows.delete(key);
      return flow;
    },
    async putSession(key, session) { if (sessions.has(key)) throw new Error('duplicate'); sessions.set(key, session); },
    async getSession(key) { return sessions.get(key) ?? null; },
    async deleteSession(key) { sessions.delete(key); },
    async getProfile(owner) { return profiles.get(owner) ?? null; },
    async updateProfile(owner, fields) {
      const record = { ...profile(owner), ...fields };
      profiles.set(owner, record);
      return record;
    },
    async recordDeposit({ depositId, ownerKey, amount }) {
      const prior = deposits.get(depositId);
      if (prior) {
        if (prior.ownerKey !== ownerKey || prior.amount !== amount) throw new Error('conflicting_deposit');
        return 'duplicate';
      }
      deposits.set(depositId, { ownerKey, amount });
      const current = profile(ownerKey);
      profiles.set(ownerKey, { ...current, lifetimeLightBanked: current.lifetimeLightBanked + amount });
      return 'applied';
    },
  };
}

export function fixtureProvider(config, clock, calls = []) {
  return {
    authorizationUrl(mode, flow) {
      const target = new URL(`/${mode}`, config.loginOrigin);
      target.searchParams.set('state', flow.state);
      return target.href;
    },
    async exchangeVerifiedCode({ code }) {
      calls.push(code);
      if (!['fixture-a', 'fixture-b'].includes(code)) throw new ProviderError('verification_failed');
      return { issuer: config.issuer, subject: code, expiresAt: clock() + 60 * 60 * 1000 };
    },
    logoutUrl() { return `${config.loginOrigin}/logout`; },
  };
}
