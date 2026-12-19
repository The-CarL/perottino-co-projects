// Read-only verification aid. This is not the trusted owner-channel approval and makes no grants.
import { readFileSync } from 'node:fs';
import { CognitoIdentityProviderClient, AdminGetUserCommand, ListTagsForResourceCommand } from '@aws-sdk/client-cognito-identity-provider';
import deployment from './deployment.json' with { type: 'json' };
import { ownerEmailHash, OWNER_EMAIL_SHA } from './owner-policy.mjs';

try {
  if (process.env.IRON_IDENTITY_OWNER_VERIFICATION !== 'approved') throw Error('Not enabled');
  const email = readFileSync(0, 'utf8').trim().toLowerCase();
  if (ownerEmailHash(email) !== OWNER_EMAIL_SHA) throw Error('Owner address mismatch');
  const pool = new CognitoIdentityProviderClient({ region: deployment.region });
  const ownership = await pool.send(new ListTagsForResourceCommand({ ResourceArn: deployment.poolArn }));
  const required = JSON.parse(process.env.PEROTTINO_PROJECT_AWS_TAGS ?? '{}');
  if (Object.keys(required).length < 5 || Object.entries(required).some(([key, value]) => ownership.Tags[key] !== value) ||
      ownership.Tags['perottino:component'] !== 'identity' || ownership.Tags['perottino:application'] !== 'iron-meridian' ||
      ownership.Tags['perottino:created-revision'] !== deployment.provisioningRevision) throw Error('Pool provenance mismatch');
  const response = await pool.send(new AdminGetUserCommand({ UserPoolId: deployment.environment.IRON_IDENTITY_POOL_ID, Username: email }));
  const claims = Object.fromEntries(response.UserAttributes.map(({ Name, Value }) => [Name, Value]));
  if (!response.Enabled || response.UserStatus !== 'CONFIRMED' || claims.email !== email || claims.email_verified !== 'true' ||
      !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(claims.sub ?? '')) throw Error('Unverified or mismatched owner account');
  process.stdout.write(claims.sub + '\n');
} catch (error) {
  console.error('Owner account could not be verified. No grant made.', error?.name ?? 'Error');
  process.exitCode = 1;
}
