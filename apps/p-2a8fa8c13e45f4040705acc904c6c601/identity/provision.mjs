// Initial provision only. Named resource reconciliation is deliberately not an adoption path.
import { CognitoIdentityProviderClient, ListUserPoolsCommand, CreateUserPoolCommand, CreateUserPoolClientCommand } from '@aws-sdk/client-cognito-identity-provider';
import { DynamoDBClient, DescribeTableCommand, CreateTableCommand, UpdateTimeToLiveCommand, UpdateContinuousBackupsCommand, waitUntilTableExists } from '@aws-sdk/client-dynamodb';
import { SecretsManagerClient, DescribeSecretCommand, CreateSecretCommand } from '@aws-sdk/client-secrets-manager';

const e = process.env;
const prefix = e.PEROTTINO_PROJECT_AWS_PREFIX;
const secretPrefix = e.PEROTTINO_PROJECT_SECRET_PREFIX;
const release = e.IRON_IDENTITY_PROVISION_SHA;
if (!prefix || !secretPrefix || !e.AWS_REGION || !e.PEROTTINO_PROJECT_AWS_TAGS || !/^[a-f0-9]{40}$/.test(release ?? '')) throw Error('Project environment and full IRON_IDENTITY_PROVISION_SHA required');
const tags = { ...JSON.parse(e.PEROTTINO_PROJECT_AWS_TAGS), 'perottino:application': 'iron-meridian', 'perottino:component': 'identity', 'perottino:created-revision': release };
const TagList = Object.entries(tags).map(([Key, Value]) => ({ Key, Value }));
const table = `${prefix}iron-identity`;
const pool = `${prefix}iron-accounts`;
const secret = `${secretPrefix}iron-cognito-client`;
const cfg = { region: e.AWS_REGION };
const db = new DynamoDBClient(cfg);
const idp = new CognitoIdentityProviderClient(cfg);
const sm = new SecretsManagerClient(cfg);
const log = (data) => process.stdout.write(JSON.stringify(data) + '\n');
let action = 'preflight';

async function assertAbsent(operation, notFound) {
  try { await operation(); } catch (err) { if (err.name === notFound) return; throw err; }
  throw Error('Existing resource: reconcile from original provisioning evidence before further changes');
}
try {
  await assertAbsent(() => db.send(new DescribeTableCommand({ TableName: table })), 'ResourceNotFoundException');
  await assertAbsent(() => sm.send(new DescribeSecretCommand({ SecretId: secret })), 'ResourceNotFoundException');
  let token;
  do {
    const result = await idp.send(new ListUserPoolsCommand({ MaxResults: 60, NextToken: token }));
    if (result.UserPools.some((item) => item.Name === pool)) throw Error('Existing user pool: no name-based adoption');
    token = result.NextToken;
  } while (token);

  action = 'dynamodb:CreateTable';
  const made = await db.send(new CreateTableCommand({ TableName: table, BillingMode: 'PAY_PER_REQUEST', DeletionProtectionEnabled: true,
    AttributeDefinitions: [{ AttributeName: 'pk', AttributeType: 'S' }], KeySchema: [{ AttributeName: 'pk', KeyType: 'HASH' }], Tags: TagList }));
  log({ IRON_IDENTITY_TABLE: table, tableArn: made.TableDescription.TableArn, tableId: made.TableDescription.TableId });

  action = 'cognito-idp:CreateUserPool';
  const result = await idp.send(new CreateUserPoolCommand({ PoolName: pool, DeletionProtection: 'ACTIVE', UserPoolTier: 'ESSENTIALS', UserPoolTags: tags,
    UsernameAttributes: ['email'], UsernameConfiguration: { CaseSensitive: false }, AutoVerifiedAttributes: ['email'], MfaConfiguration: 'OFF',
    AccountRecoverySetting: { RecoveryMechanisms: [{ Name: 'verified_email', Priority: 1 }] },
    AdminCreateUserConfig: { AllowAdminCreateUserOnly: false },
    Policies: { PasswordPolicy: { MinimumLength: 12, RequireLowercase: false, RequireUppercase: false, RequireNumbers: false, RequireSymbols: false, TemporaryPasswordValidityDays: 1 } },
    EmailConfiguration: { EmailSendingAccount: 'COGNITO_DEFAULT' },
    VerificationMessageTemplate: { DefaultEmailOption: 'CONFIRM_WITH_CODE', EmailSubject: 'Your Iron Meridian code', EmailMessage: 'Your Iron Meridian verification code is {####}. If you did not request it, ignore this message.' },
  }));
  const poolId = result.UserPool.Id;
  log({ IRON_IDENTITY_POOL_ID: poolId, poolArn: result.UserPool.Arn });

  action = 'cognito-idp:CreateUserPoolClient';
  const { UserPoolClient: app } = await idp.send(new CreateUserPoolClientCommand({ UserPoolId: poolId, ClientName: `${prefix}iron-web`, GenerateSecret: true,
    ExplicitAuthFlows: ['ALLOW_USER_PASSWORD_AUTH', 'ALLOW_REFRESH_TOKEN_AUTH'], PreventUserExistenceErrors: 'ENABLED', EnableTokenRevocation: true,
    AllowedOAuthFlowsUserPoolClient: false, ReadAttributes: ['email', 'email_verified'], WriteAttributes: ['email'],
    IdTokenValidity: 10, AccessTokenValidity: 10, RefreshTokenValidity: 1, TokenValidityUnits: { IdToken: 'minutes', AccessToken: 'minutes', RefreshToken: 'hours' },
  }));
  log({ IRON_IDENTITY_CLIENT_ID: app.ClientId });
  if (!app.ClientSecret) throw Error('Cognito did not issue a client secret');

  action = 'secretsmanager:CreateSecret';
  const secretResult = await sm.send(new CreateSecretCommand({ Name: secret, Description: 'Iron Meridian Cognito server-side app client secret', SecretString: app.ClientSecret, Tags: TagList }));
  log({ IRON_IDENTITY_CLIENT_SECRET_ARN: secretResult.ARN });

  action = 'dynamodb:DescribeTable waiter';
  await waitUntilTableExists({ client: db, maxWaitTime: 180 }, { TableName: table });
  action = 'dynamodb:UpdateTimeToLive';
  await db.send(new UpdateTimeToLiveCommand({ TableName: table, TimeToLiveSpecification: { AttributeName: 'ttl', Enabled: true } }));
  action = 'dynamodb:UpdateContinuousBackups';
  await db.send(new UpdateContinuousBackupsCommand({ TableName: table, PointInTimeRecoverySpecification: { PointInTimeRecoveryEnabled: true, RecoveryPeriodInDays: 7 } }));
  log({ retention: '7-day PITR; TTL on session/rate rows', status: 'provisioned' });
} catch (err) {
  // SDK payloads can include secrets or user data; only log operation and error class/HTTP status.
  console.error(JSON.stringify({ action, region: cfg.region, table, pool, secret, error: err.name, status: err.$metadata?.httpStatusCode }));
  process.exitCode = 1;
}
