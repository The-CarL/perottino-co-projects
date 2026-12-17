// Independently pinned product identity. Never take the public origin from Host.
export const PRODUCT_ID = 'p-da5ec250c0871c4090b788accb8716de';
export const ORIGIN = 'https://game.apps.co.carloperottino.com';
export const CALLBACK_PATH = '/auth/callback';

export function parseCustomerAuth(input) {
  const required = ['ClientId', 'LoginOrigin', 'Issuer', 'CallbackUrl', 'LogoutUrl', 'GoogleEnabled'];
  if (!input || Object.keys(input).length !== required.length ||
      !required.every(key => typeof input[key] === 'string')) throw new Error('Invalid Flux Cognito output');
  const { ClientId, LoginOrigin, Issuer, CallbackUrl, LogoutUrl, GoogleEnabled } = input;
  const pool = /^https:\/\/cognito-idp\.([a-z]{2}-[a-z]+-\d+)\.amazonaws\.com\/([a-z]{2}-[a-z]+-\d+)_[A-Za-z0-9]{1,55}$/.exec(Issuer);
  const login = /^https:\/\/([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)\.auth\.([a-z]{2}-[a-z]+-\d+)\.amazoncognito\.com$/.exec(LoginOrigin);
  if (!pool || !login || pool[1] !== pool[2] || pool[1] !== login[2] ||
      !/^[a-z0-9]{1,128}$/i.test(ClientId) || CallbackUrl !== `${ORIGIN}${CALLBACK_PATH}` ||
      LogoutUrl !== `${ORIGIN}/` || !['false', 'true'].includes(GoogleEnabled)) {
    throw new Error('Invalid Flux Cognito public client scope');
  }
  return { ...input, poolId: Issuer.split('/').at(-1) };
}
