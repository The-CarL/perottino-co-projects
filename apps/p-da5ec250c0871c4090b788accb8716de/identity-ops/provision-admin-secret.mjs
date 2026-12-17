// Read the authorized founder restriction from a trusted stdin pipeline.
// No email is written to source, files, process argv, or output.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import {
  CreateSecretCommand, DescribeSecretCommand, SecretsManagerClient,
} from '@aws-sdk/client-secrets-manager';
const Name = `${process.env.PEROTTINO_PROJECT_SECRET_PREFIX || ''}flux-ridge-admin-email`;
const tags = JSON.parse(process.env.PEROTTINO_PROJECT_AWS_TAGS || 'null');
if (!process.env.PEROTTINO_PROJECT_SECRET_PREFIX || !tags?.['factory:project-id']) throw new Error('Missing AWS project scope');
const value = readFileSync(0, 'utf8').trim().toLowerCase();
if (value.length > 254 || !/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(value)) {
  throw new Error('No authorized founder email available from stdin');
}
Object.assign(tags, {
  'perottino:application': 'flux-ridge-exec',
  'perottino:commit': execFileSync('git', ['rev-parse', 'HEAD'], {encoding:'utf8'}).trim(),
  'perottino:branch': execFileSync('git', ['branch', '--show-current'], {encoding:'utf8'}).trim(),
  'perottino:author': 'Noor Reed',
});
const params = {
  Name, Description: 'Flux Ridge verified-account admin restriction; ECS secret injection only',
  SecretString: value, Tags: Object.entries(tags).map(([Key,Value]) => ({Key,Value})),
};
const client = new SecretsManagerClient({ maxAttempts: 2 });
async function aws(command) {
  try {
    return await client.send(command);
  } catch (error) {
    // Never print AWS error contents from secret-taking commands.
    const kind = /^[A-Za-z]{1,100}$/.test(error.name) ? error.name : 'AWS API failure';
    throw new Error(`${command.constructor.name}: ${kind}`);
  }
}
// CreateSecret rejects existing names; deliberately never updates/adopts one.
const { ARN } = await aws(new CreateSecretCommand(params));
console.log(JSON.stringify({ secretArn: ARN }));
const described = await aws(new DescribeSecretCommand({ SecretId: ARN }));
const actual = Object.fromEntries(described.Tags.map(({Key,Value}) => [Key, Value]));
if (described.ARN !== ARN || described.Name !== Name || Object.entries(tags).some(([k,v]) => actual[k] !== v)) {
  throw new Error('Created secret metadata did not match ownership record');
}
console.log(JSON.stringify({ verifiedSecretMetadata: true, application: actual['perottino:application'] }));
