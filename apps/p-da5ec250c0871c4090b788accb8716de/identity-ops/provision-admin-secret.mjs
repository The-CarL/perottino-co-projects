// Read the authorized founder restriction from a trusted stdin pipeline.
// No email is written to source, files, process argv, or output.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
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
function aws(args, input) {
  try {
    // Use a native pipe for the AWS CLI's file:///dev/stdin reopen.
    return JSON.parse(execFileSync('sh', ['-c', 'cat | aws secretsmanager "$@"', 'flux-secret', ...args], {input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe']}));
  } catch (error) {
    // Never print error objects/stderr from secret-taking commands.
    const kind = /\(([A-Za-z]+(?:Exception|Error))\)/.exec(error.stderr || '')?.[1] ?? 'AWS CLI failure';
    throw new Error(`${args[0]}: ${kind}`);
  }
}
// CreateSecret rejects existing names; deliberately never updates/adopts one.
const { ARN } = aws(['create-secret', '--cli-input-json', 'file:///dev/stdin'], JSON.stringify(params));
console.log(JSON.stringify({ secretArn: ARN }));
const described = aws(['describe-secret', '--secret-id', ARN]);
const actual = Object.fromEntries(described.Tags.map(({Key,Value}) => [Key, Value]));
if (described.ARN !== ARN || described.Name !== Name || Object.entries(tags).some(([k,v]) => actual[k] !== v)) {
  throw new Error('Created secret metadata did not match ownership record');
}
console.log(JSON.stringify({ verifiedSecretMetadata: true, application: actual['perottino:application'] }));
