// Create only this application's tagged resources. No legacy/auth/DNS changes.
// Writes an ownership/provenance record after each successful create. Check
// that record and AWS before retrying any uncertain creation.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import {
  CognitoIdentityProviderClient, CreateUserPoolCommand, CreateUserPoolClientCommand,
  CreateUserPoolDomainCommand, DescribeUserPoolCommand, DescribeUserPoolClientCommand,
} from '@aws-sdk/client-cognito-identity-provider';
import {
  DynamoDBClient, CreateTableCommand, DescribeTableCommand, ListTagsOfResourceCommand,
  UpdateTimeToLiveCommand, DescribeTimeToLiveCommand, UpdateContinuousBackupsCommand,
  DescribeContinuousBackupsCommand, waitUntilTableExists,
} from '@aws-sdk/client-dynamodb';
import { CALLBACK_PATH, ORIGIN, PRODUCT_ID, parseCustomerAuth } from '../server/identity/product.js';

const [mode, path] = process.argv.slice(2);
const prefix = process.env.PEROTTINO_PROJECT_AWS_PREFIX;
const region = process.env.AWS_REGION;
if (!path || !['create', 'verify'].includes(mode) || !prefix || !region) throw new Error('Usage: node identity-ops/provision.mjs create|verify /private/path/identity-record.json');
const tableName = `${prefix}flux-identity`;
const poolName = `${prefix}flux-identity`;
const domain = `${prefix}flux-id`;
if (domain.length > 63) throw new Error('Owned Cognito domain would exceed the 63-character limit');
const ownership = JSON.parse(process.env.PEROTTINO_PROJECT_AWS_TAGS || 'null');
if (!ownership?.['factory:project-id']) throw new Error('Required factory ownership tags absent');
const ddb = new DynamoDBClient({ region });
const cognito = new CognitoIdentityProviderClient({ region });
const write = () => {
  writeFileSync(path + '.tmp', JSON.stringify(record, null, 2) + '\n', { mode: 0o600 });
  renameSync(path + '.tmp', path);
};
function check(test, message) { if (!test) throw new Error(message); }
function compareTags(actual) {
  for (const [key, value] of Object.entries(record.tags)) check(actual?.[key] === value, `Ownership/provenance mismatch: ${key}`);
  for (const [key, value] of Object.entries(ownership)) check(actual?.[key] === value, `Installation ownership mismatch: ${key}`);
}
const record = mode === 'verify'
  ? JSON.parse(readFileSync(path, 'utf8'))
  : { id: PRODUCT_ID, origin: ORIGIN, region, tableName, poolName, domain, createdAt: new Date().toISOString(), tags: {
      ...ownership,
      'perottino:application': 'flux-identity',
      'perottino:commit': execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
      'perottino:branch': execFileSync('git', ['branch', '--show-current'], { encoding: 'utf8' }).trim(),
      'perottino:author': 'Noor Reed',
    } };
check(record.id === PRODUCT_ID && record.origin === ORIGIN && record.region === region &&
  record.tableName === tableName && record.poolName === poolName && record.domain === domain, 'Record is not this application');
async function verifyTable() {
  const { Table } = await ddb.send(new DescribeTableCommand({ TableName: tableName }));
  check(Table.TableArn === record.tableArn && Table.TableStatus === 'ACTIVE' &&
    Table.KeySchema?.length === 1 && Table.KeySchema[0].AttributeName === 'pk' &&
    Table.BillingModeSummary?.BillingMode === 'PAY_PER_REQUEST', 'Table configuration mismatch');
  const { Tags } = await ddb.send(new ListTagsOfResourceCommand({ ResourceArn: Table.TableArn }));
  compareTags(Object.fromEntries(Tags.map(({ Key, Value }) => [Key, Value])));
  return Table;
}
async function verifiedPool() {
  const { UserPool } = await cognito.send(new DescribeUserPoolCommand({ UserPoolId: record.poolId }));
  check(UserPool?.Arn === record.poolArn && UserPool?.Name === poolName, 'Pool record mismatch');
  compareTags(UserPool.UserPoolTags);
  return UserPool;
}
const callback = ORIGIN + CALLBACK_PATH;
const logout = ORIGIN + '/';
if (mode === 'create') {
  check(!existsSync(path), 'Existing creation record: inspect AWS and use verify; do not re-create');
  await ddb.send(new DescribeTableCommand({ TableName: tableName })).then(() => {
    throw new Error('Table name already in use; refusing to adopt it');
  }, error => { if (error.name !== 'ResourceNotFoundException') throw error; });
  write();
  const { TableDescription } = await ddb.send(new CreateTableCommand({
    TableName: tableName, BillingMode: 'PAY_PER_REQUEST', DeletionProtectionEnabled: true,
    AttributeDefinitions: [{ AttributeName: 'pk', AttributeType: 'S' }],
    KeySchema: [{ AttributeName: 'pk', KeyType: 'HASH' }],
    Tags: Object.entries(record.tags).map(([Key, Value]) => ({ Key, Value })),
  }));
  record.tableArn = TableDescription.TableArn;
  write();
  await waitUntilTableExists({ client: ddb, maxWaitTime: 120, minDelay: 2, maxDelay: 10 }, { TableName: tableName });
  await verifyTable();
  await ddb.send(new UpdateTimeToLiveCommand({ TableName: tableName, TimeToLiveSpecification: { Enabled: true, AttributeName: 'ttl' } }));
  try {
    await ddb.send(new UpdateContinuousBackupsCommand({ TableName: tableName, PointInTimeRecoverySpecification: {
      PointInTimeRecoveryEnabled: true, RecoveryPeriodInDays: 7,
    } }));
  } catch (error) {
    if (!/^AccessDenied/.test(error.name)) throw error;
    console.error('DynamoDB PITR not granted; record backup posture from DescribeContinuousBackups.');
  }
  const { UserPool } = await cognito.send(new CreateUserPoolCommand({
    PoolName: poolName, UserPoolTags: record.tags, UserPoolTier: 'LITE', DeletionProtection: 'ACTIVE',
    AdminCreateUserConfig: { AllowAdminCreateUserOnly: false }, AutoVerifiedAttributes: ['email'],
    UsernameAttributes: ['email'], UsernameConfiguration: { CaseSensitive: false },
    UserAttributeUpdateSettings: { AttributesRequireVerificationBeforeUpdate: ['email'] },
    EmailConfiguration: { EmailSendingAccount: 'COGNITO_DEFAULT' },
    VerificationMessageTemplate: { DefaultEmailOption: 'CONFIRM_WITH_CODE' },
    AccountRecoverySetting: { RecoveryMechanisms: [{ Name: 'verified_email', Priority: 1 }] },
    Policies: { PasswordPolicy: { MinimumLength: 12, RequireUppercase: true, RequireLowercase: true,
      RequireNumbers: true, RequireSymbols: true, TemporaryPasswordValidityDays: 1 } },
  }));
  record.poolId = UserPool.Id;
  record.poolArn = UserPool.Arn;
  write();
  await verifiedPool();
  const { UserPoolClient } = await cognito.send(new CreateUserPoolClientCommand({
    UserPoolId: record.poolId, ClientName: 'flux-ridge-browser', GenerateSecret: false,
    AllowedOAuthFlowsUserPoolClient: true, AllowedOAuthFlows: ['code'], AllowedOAuthScopes: ['openid', 'email'],
    SupportedIdentityProviders: ['COGNITO'], CallbackURLs: [callback], LogoutURLs: [logout], DefaultRedirectURI: callback,
    PreventUserExistenceErrors: 'ENABLED', EnableTokenRevocation: true,
    // Do not enable password-auth for the public client; hosted login is the normal flow.
    ExplicitAuthFlows: ['ALLOW_REFRESH_TOKEN_AUTH'], ReadAttributes: ['email', 'email_verified'], WriteAttributes: ['email'],
    AccessTokenValidity: 15, IdTokenValidity: 15, RefreshTokenValidity: 1,
    TokenValidityUnits: { AccessToken: 'minutes', IdToken: 'minutes', RefreshToken: 'days' },
  }));
  record.clientId = UserPoolClient.ClientId;
  write();
  await verifiedPool();
  await cognito.send(new CreateUserPoolDomainCommand({ UserPoolId: record.poolId, Domain: domain, ManagedLoginVersion: 1 }));
  record.domainCreated = true;
  write();
}
const table = await verifyTable();
const { TimeToLiveDescription: ttl } = await ddb.send(new DescribeTimeToLiveCommand({ TableName: tableName }));
check(ttl.AttributeName === 'ttl' && ['ENABLING', 'ENABLED'].includes(ttl.TimeToLiveStatus), 'TTL missing');
let pitr = 'not observable';
try {
  const { ContinuousBackupsDescription: backups } = await ddb.send(new DescribeContinuousBackupsCommand({ TableName: tableName }));
  pitr = backups.PointInTimeRecoveryDescription.PointInTimeRecoveryStatus;
} catch (error) { if (!/^AccessDenied/.test(error.name)) throw error; }
console.log(JSON.stringify({ tableArn: table.TableArn, ttl: ttl.TimeToLiveStatus, pitr }));
const pool = await verifiedPool();
check(pool.Domain === record.domain && pool.AutoVerifiedAttributes?.includes('email') &&
  pool.UserAttributeUpdateSettings?.AttributesRequireVerificationBeforeUpdate?.includes('email') &&
  !pool.AdminCreateUserConfig?.AllowAdminCreateUserOnly, 'Owned pool domain or email settings mismatch');
const { UserPoolClient: client } = await cognito.send(new DescribeUserPoolClientCommand({ UserPoolId: pool.Id, ClientId: record.clientId }));
check(client.UserPoolId === pool.Id && !client.ClientSecret && client.AllowedOAuthFlowsUserPoolClient &&
  JSON.stringify(client.AllowedOAuthFlows) === '["code"]' && JSON.stringify(client.CallbackURLs) === JSON.stringify([callback]) &&
  JSON.stringify(client.LogoutURLs) === JSON.stringify([logout]) &&
  JSON.stringify(client.SupportedIdentityProviders) === '["COGNITO"]', 'Client scope mismatch');
const customerAuth = {
  ClientId: client.ClientId, LoginOrigin: `https://${pool.Domain}.auth.${region}.amazoncognito.com`,
  Issuer: `https://cognito-idp.${region}.amazonaws.com/${pool.Id}`, CallbackUrl: callback, LogoutUrl: logout, GoogleEnabled: 'false',
};
parseCustomerAuth(customerAuth);
console.log(JSON.stringify({ id: PRODUCT_ID, origin: ORIGIN, customerAuth }));
