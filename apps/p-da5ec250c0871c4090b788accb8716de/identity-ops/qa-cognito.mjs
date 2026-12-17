// Temporary, owned Cognito mechanics lab with synthetic identities only.
// Writes public metadata/ownership IDs, never user credentials. No DNS changes.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import {
  CognitoIdentityProviderClient, CreateUserPoolCommand, DescribeUserPoolCommand,
  CreateUserPoolClientCommand, DescribeUserPoolClientCommand, DeleteUserPoolClientCommand,
  CreateUserPoolDomainCommand, DescribeUserPoolDomainCommand, DeleteUserPoolDomainCommand,
  DeleteUserPoolCommand, ListTagsForResourceCommand,
} from '@aws-sdk/client-cognito-identity-provider';
import { randomBytes } from 'node:crypto';
import { CALLBACK_PATH, ORIGIN, PRODUCT_ID, parseCustomerAuth } from '../server/identity/product.js';

const [mode, path] = process.argv.slice(2);
const { AWS_REGION: region, PEROTTINO_PROJECT_AWS_PREFIX: prefix, PEROTTINO_PROJECT_AWS_TAGS } = process.env;
const baseTags = JSON.parse(PEROTTINO_PROJECT_AWS_TAGS || 'null');
if (!path || !prefix || !region || !baseTags?.['factory:project-id'] || !['create', 'verify', 'retire'].includes(mode)) {
  throw new Error('Usage: qa-cognito.mjs create|verify|retire /private/path/record.json in approved AWS scope');
}
const marker = 'flux-ridge-cognito-qa';
const client = new CognitoIdentityProviderClient({ region, maxAttempts: 2 });
const check = (yes, message) => { if (!yes) throw new Error(message); };
const send = command => client.send(command, { abortSignal: AbortSignal.timeout(8000) });
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
let record;
const save = () => {
  writeFileSync(`${path}.tmp`, JSON.stringify(record, null, 2) + '\n', { mode: 0o600 });
  renameSync(`${path}.tmp`, path);
};

async function owned() {
  check(record.id === PRODUCT_ID && record.origin === ORIGIN && record.region === region &&
    record.marker === marker && record.poolName.startsWith(`${prefix}flux-auth-qa-`) && record.domain.startsWith('flux-ridge-qa-') &&
    record.tags?.['perottino:application'] === marker, 'Unrecognized QA record');
  const { UserPool: pool } = await send(new DescribeUserPoolCommand({ UserPoolId: record.poolId }));
  check(pool.Id === record.poolId && pool.Arn === record.poolArn && pool.Name === record.poolName, 'QA pool identity mismatch');
  const { Tags } = await send(new ListTagsForResourceCommand({ ResourceArn: pool.Arn }));
  for (const [key, value] of Object.entries({ ...record.tags, ...baseTags })) check(Tags[key] === value, `Missing ownership ${key}`);
  return pool;
}
async function recordedClient() {
  const { UserPoolClient: app } = await send(new DescribeUserPoolClientCommand({ UserPoolId: record.poolId, ClientId: record.clientId }));
  check(app.ClientId === record.clientId && app.ClientName === marker && !app.ClientSecret &&
    app.CallbackURLs?.length === 1 && app.CallbackURLs[0] === ORIGIN + CALLBACK_PATH &&
    app.LogoutURLs?.length === 1 && app.LogoutURLs[0] === `${ORIGIN}/`, 'QA client metadata mismatch');
}
async function checkDomain() {
  const { DomainDescription: domain } = await send(new DescribeUserPoolDomainCommand({ Domain: record.domain }));
  check(domain.UserPoolId === record.poolId, 'QA domain belongs to a different pool');
  return domain.Status;
}
try {
  if (mode === 'create') {
    check(!existsSync(path), 'QA record already exists; inspect and retire only after ownership checks');
    const suffix = randomBytes(5).toString('hex');
    const scope8 = baseTags['factory:project-id'].slice(0, 8);
    record = {
      id: PRODUCT_ID, origin: ORIGIN, region, marker,
      poolName: `${prefix}flux-auth-qa-${suffix}`, domain: `flux-ridge-qa-${scope8}-${suffix}`,
      tags: { ...baseTags, 'perottino:application': marker, 'perottino:commit': git('rev-parse', 'HEAD'),
        'perottino:branch': git('branch', '--show-current'), 'perottino:author': 'Noor Reed' },
    };
    save();
    // No self-signup or email delivery; create synthetic verified QA identities out-of-band only here.
    const { UserPool } = await send(new CreateUserPoolCommand({
      PoolName: record.poolName, UserPoolTags: record.tags, UserPoolTier: 'LITE',
      UsernameConfiguration: { CaseSensitive: false }, UsernameAttributes: ['email'],
      AdminCreateUserConfig: { AllowAdminCreateUserOnly: true },
      AccountRecoverySetting: { RecoveryMechanisms: [{ Name: 'admin_only', Priority: 1 }] },
      MfaConfiguration: 'OFF',
    }));
    record.poolId = UserPool.Id;
    record.poolArn = UserPool.Arn;
    save();
    await owned();
    const { UserPoolClient } = await send(new CreateUserPoolClientCommand({
      UserPoolId: record.poolId, ClientName: marker, GenerateSecret: false,
      ExplicitAuthFlows: ['ALLOW_USER_SRP_AUTH', 'ALLOW_REFRESH_TOKEN_AUTH'],
      CallbackURLs: [ORIGIN + CALLBACK_PATH], LogoutURLs: [`${ORIGIN}/`],
      AllowedOAuthFlowsUserPoolClient: true, AllowedOAuthFlows: ['code'], AllowedOAuthScopes: ['openid', 'email'],
      SupportedIdentityProviders: ['COGNITO'], EnableTokenRevocation: true, PreventUserExistenceErrors: 'ENABLED',
      ReadAttributes: ['email', 'email_verified'], WriteAttributes: ['email'],
    }));
    record.clientId = UserPoolClient.ClientId;
    save();
    await recordedClient();
    await send(new CreateUserPoolDomainCommand({ UserPoolId: record.poolId, Domain: record.domain, ManagedLoginVersion: 1 }));
    record.domainCreated = true;
    save();
  } else {
    record = JSON.parse(readFileSync(path, 'utf8'));
  }
  await owned();
  if (record.clientId) await recordedClient();
  if (mode === 'retire') {
    if (record.domainCreated) {
      await checkDomain();
      await send(new DeleteUserPoolDomainCommand({ UserPoolId: record.poolId, Domain: record.domain }));
      record.domainCreated = false;
      save();
    }
    if (record.clientId) {
      await send(new DeleteUserPoolClientCommand({ UserPoolId: record.poolId, ClientId: record.clientId }));
      delete record.clientId;
      save();
    }
    await send(new DeleteUserPoolCommand({ UserPoolId: record.poolId }));
    const missing = await send(new DescribeUserPoolCommand({ UserPoolId: record.poolId })).then(() => false, error => error.name === 'ResourceNotFoundException');
    check(missing, 'Could not verify retirement');
    record.retired = true;
    save();
    console.log('Owned QA pool retired and absence verified.');
  } else {
    check(record.domainCreated, 'No QA domain creation recorded');
    const status = await checkDomain();
    const auth = {
      ClientId: record.clientId, Issuer: `https://cognito-idp.${region}.amazonaws.com/${record.poolId}`,
      LoginOrigin: `https://${record.domain}.auth.${region}.amazoncognito.com`,
      CallbackUrl: ORIGIN + CALLBACK_PATH, LogoutUrl: `${ORIGIN}/`, GoogleEnabled: 'false',
    };
    parseCustomerAuth(auth);
    console.log(JSON.stringify({ status, publicOutput: { id: PRODUCT_ID, origin: ORIGIN, customerAuth: auth } }));
  }
} catch (error) {
  console.error(`QA pool ${mode} incomplete: ${error.name}`);
  process.exitCode = 1;
} finally {
  client.destroy();
}
