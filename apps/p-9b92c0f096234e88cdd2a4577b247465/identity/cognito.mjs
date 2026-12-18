import { createHmac } from 'node:crypto';
import {
  CognitoIdentityProviderClient, ConfirmForgotPasswordCommand, ConfirmSignUpCommand, ForgotPasswordCommand,
  InitiateAuthCommand, ResendConfirmationCodeCommand, SignUpCommand,
} from '@aws-sdk/client-cognito-identity-provider';
import { GetSecretValueCommand, SecretsManagerClient } from '@aws-sdk/client-secrets-manager';
import { CognitoJwtVerifier } from 'aws-jwt-verify';
import { IdentityError } from './domain.mjs';

const busy = () => new IdentityError(429, 'try_later', 'Too many requests. Wait a few minutes and try again.');
const badCredentials = () => new IdentityError(401, 'invalid_credentials', 'Email or password did not match a confirmed account.');
function providerError(error, fallback) {
  if (['TooManyRequestsException', 'TooManyFailedAttemptsException', 'LimitExceededException'].includes(error.name)) throw busy();
  if (error.name === 'CodeMismatchException') throw new IdentityError(400, 'invalid_code', 'That email code was not accepted.');
  if (error.name === 'ExpiredCodeException') throw new IdentityError(400, 'expired_code', 'That email code expired. Request a new one.');
  if (error.name === 'InvalidPasswordException') throw new IdentityError(400, 'invalid_input', 'Cognito did not accept that password. Choose another one.');
  if (fallback) throw fallback;
  throw error;
}

export function createCognito({ region, poolId, clientId, secretId }) {
  if (!poolId || !clientId || !secretId) throw new Error('IRON_COGNITO_POOL_ID, IRON_COGNITO_CLIENT_ID and IRON_COGNITO_SECRET_ID are required');
  const client = new CognitoIdentityProviderClient({ region, maxAttempts: 1 });
  const vault = new SecretsManagerClient({ region, maxAttempts: 2 });
  const send = (command) => client.send(command, { abortSignal: AbortSignal.timeout(8000) });
  const verifier = CognitoJwtVerifier.create({ userPoolId: poolId, clientId, tokenUse: 'id' });
  let cachedSecret;
  const appSecret = () => cachedSecret ??= vault.send(new GetSecretValueCommand({ SecretId: secretId }), { abortSignal: AbortSignal.timeout(5000) }).then(({ SecretString }) => {
    if (typeof SecretString !== 'string' || SecretString.length < 24) throw new Error('Cognito secret is unavailable');
    return SecretString;
  }).catch((error) => { cachedSecret = null; throw error; });
  const secretHash = async (email) => createHmac('sha256', await appSecret()).update(email + clientId).digest('base64');
  const publicOptions = async (email) => ({ ClientId: clientId, Username: email, SecretHash: await secretHash(email) });

  async function authenticate(email, password) {
    const hash = await secretHash(email);
    let result;
    try {
      result = await send(new InitiateAuthCommand({ ClientId: clientId, AuthFlow: 'USER_PASSWORD_AUTH',
        AuthParameters: { USERNAME: email, PASSWORD: password, SECRET_HASH: hash },
      }));
    } catch (error) {
      if (['UserNotFoundException', 'NotAuthorizedException', 'UserNotConfirmedException', 'PasswordResetRequiredException'].includes(error.name)) throw badCredentials();
      providerError(error);
    }
    // No Cognito credentials are serialized to the browser or written to durable application storage.
    // Only a successful, signed ID token—not a challenge response—is eligible for an app session.
    if (!result.AuthenticationResult?.IdToken || result.ChallengeName) throw badCredentials();
    let claims;
    try { claims = await verifier.verify(result.AuthenticationResult.IdToken); } catch { throw badCredentials(); }
    if (typeof claims.sub !== 'string' || claims.email_verified !== true || typeof claims.email !== 'string'
      || claims.email.toLowerCase() !== email || !Number.isSafeInteger(claims.auth_time)) throw badCredentials();
    return { issuer: claims.iss, sub: claims.sub, verifiedEmail: claims.email.toLowerCase(), authAt: claims.auth_time, proofExp: claims.exp };
  }

  return {
    async keyedHash(purpose, value) {
      return createHmac('sha256', await appSecret()).update(`iron-meridian/v1/${purpose}\0`).update(value).digest('base64url');
    },
    async signup(email, password) {
      try {
        const result = await send(new SignUpCommand({ ...await publicOptions(email), Password: password,
          UserAttributes: [{ Name: 'email', Value: email }],
        }));
        if (result.UserConfirmed) throw new Error('Pool unexpectedly allowed signup without a mailbox challenge');
        return true;
      } catch (error) {
        if (error.name === 'UsernameExistsException') return false;
        providerError(error);
      }
    },
    async confirm(email, code) {
      const options = await publicOptions(email);
      try {
        await send(new ConfirmSignUpCommand({ ...options, ConfirmationCode: code, ForceAliasCreation: false }));
      } catch (error) {
        providerError(error, new IdentityError(400, 'confirmation_failed', 'Confirmation was not accepted. If already confirmed, sign in instead.'));
      }
    },
    async resend(email) {
      try {
        await send(new ResendConfirmationCodeCommand(await publicOptions(email)));
      } catch (error) {
        if (['UserNotFoundException', 'NotAuthorizedException', 'InvalidParameterException'].includes(error.name)) return;
        providerError(error);
      }
    },
    authenticate,
    async recovery(email) {
      try {
        await send(new ForgotPasswordCommand(await publicOptions(email)));
      } catch (error) {
        if (['UserNotFoundException', 'NotAuthorizedException', 'InvalidParameterException', 'UserNotConfirmedException'].includes(error.name)) return;
        providerError(error);
      }
    },
    async reset(email, code, password) {
      const options = await publicOptions(email);
      try {
        await send(new ConfirmForgotPasswordCommand({ ...options, ConfirmationCode: code, Password: password }));
      } catch (error) {
        // Only definitive provider rejections let the adapter restore the previous epoch.
        // A timeout, connection reset, or unexpected AWS failure could follow a committed change.
        const definitive = ['UserNotFoundException', 'UserNotConfirmedException', 'InvalidParameterException',
          'NotAuthorizedException', 'CodeMismatchException', 'ExpiredCodeException', 'InvalidPasswordException',
          'PasswordHistoryPolicyViolationException', 'LimitExceededException', 'TooManyRequestsException', 'TooManyFailedAttemptsException'];
        if (!definitive.includes(error.name)) throw error;
        providerError(error, new IdentityError(400, 'reset_failed', 'The password reset was not accepted. Request a new code and try again.'));
      }
    },
  };
}
