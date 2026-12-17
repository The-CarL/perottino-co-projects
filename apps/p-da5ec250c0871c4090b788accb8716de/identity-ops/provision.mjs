// Scoped, create-only DynamoDB provisioning. Deliberately never mutates Cognito,
// the existing public OAuth client, or DNS. Keep private record outside Git.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import {
  DynamoDBClient, CreateTableCommand, DescribeTableCommand, ListTagsOfResourceCommand,
  UpdateTimeToLiveCommand, DescribeTimeToLiveCommand, UpdateContinuousBackupsCommand,
  DescribeContinuousBackupsCommand, waitUntilTableExists,
} from '@aws-sdk/client-dynamodb';
import { ORIGIN, PRODUCT_ID } from '../server/identity/product.js';

const [mode, path] = process.argv.slice(2);
const prefix = process.env.PEROTTINO_PROJECT_AWS_PREFIX;
const region = process.env.AWS_REGION;
if (!path || !['create', 'verify'].includes(mode) || !prefix || !region) throw new Error('Usage: node identity-ops/provision.mjs create|verify /private/path/identity-record.json');
const tableName = `${prefix}flux-identity`;
const ownership = JSON.parse(process.env.PEROTTINO_PROJECT_AWS_TAGS || 'null');
if (!ownership?.['factory:project-id']) throw new Error('Required factory ownership tags absent');
const ddb = new DynamoDBClient({ region });
const write = () => {
  writeFileSync(path + '.tmp', JSON.stringify(record, null, 2) + '\n', { mode: 0o600 });
  renameSync(path + '.tmp', path);
};
function check(test, message) { if (!test) throw new Error(message); }
const record = mode === 'verify'
  ? JSON.parse(readFileSync(path, 'utf8'))
  : { id: PRODUCT_ID, origin: ORIGIN, region, tableName, createdAt: new Date().toISOString(), tags: {
      ...ownership,
      'perottino:application': 'flux-ridge-runtime',
      'perottino:commit': execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
      'perottino:branch': execFileSync('git', ['branch', '--show-current'], { encoding: 'utf8' }).trim(),
      'perottino:author': 'Noor Reed',
    } };
check(record.id === PRODUCT_ID && record.origin === ORIGIN && record.region === region &&
  record.tableName === tableName, 'Record is not this application');
async function verifyTable() {
  const { Table } = await ddb.send(new DescribeTableCommand({ TableName: tableName }));
  check(Table.TableArn === record.tableArn && Table.TableStatus === 'ACTIVE' &&
    Table.KeySchema?.length === 1 && Table.KeySchema[0].AttributeName === 'pk' &&
    Table.BillingModeSummary?.BillingMode === 'PAY_PER_REQUEST' && Table.DeletionProtectionEnabled,
    'Table configuration mismatch');
  const { Tags } = await ddb.send(new ListTagsOfResourceCommand({ ResourceArn: Table.TableArn }));
  const actual = Object.fromEntries(Tags.map(({ Key, Value }) => [Key, Value]));
  for (const [key, value] of Object.entries({ ...record.tags, ...ownership })) {
    check(actual[key] === value, `Ownership/provenance mismatch: ${key}`);
  }
  return Table;
}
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
