import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { template } from './build.mjs';

const root = fileURLToPath(new URL('.', import.meta.url));
const git = (...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim();
function aws(service, op, data, absent) {
  try {
    const value = execFileSync('aws', [service, op, '--region', process.env.AWS_REGION, '--output', 'json', '--cli-input-json', JSON.stringify(data)], {
      encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, AWS_PAGER: '' }, timeout: 45_000,
    }).trim();
    return value ? JSON.parse(value) : null;
  } catch (e) {
    const text = String(e.stderr || '');
    const code = /An error occurred \(([\w.-]+)\)/.exec(text)?.[1];
    if (absent?.(code, text)) return null;
    if (code === 'ValidationError' && /No updates are to be performed/.test(text)) return { unchanged: true };
    throw new Error(`${service}:${op} ${code || e.code || 'failed'}`);
  }
}
const must = (condition, reason) => { if (!condition) throw new Error(reason); };
const entries = object => Object.entries(object).map(([Key, Value]) => ({ Key, Value }));
const toObject = list => Object.fromEntries(list.map(({ Key, Value }) => [Key, Value]));
const matches = (actual, expected) => Object.entries(expected).every(([k, v]) => actual?.[k] === v);
const noStack = (code, err) => code === 'ValidationError' && /does not exist/.test(err);
const noFunction = code => code === 'ResourceNotFoundException';

function main() {
  const [operation, run] = process.argv.slice(2);
  const env = process.env;
  must(['plan', 'create', 'update'].includes(operation) && /^[a-f0-9]{64}$/.test(run ?? ''),
    'Usage: node deploy.mjs <plan|create|update> <turnId>');
  const scoped = JSON.parse(env.PEROTTINO_PROJECT_AWS_TAGS ?? '{}');
  const scope = env.PEROTTINO_PROJECT_AWS_SCOPE;
  const name = JSON.parse(env.PEROTTINO_PROJECT_HTTPS_SITES ?? '[]').find(x => x.host === 'game')?.functionName;
  const host = 'game.apps.co.carloperottino.com';
  must(env.PEROTTINO_PROJECT_DOMAIN === 'apps.co.carloperottino.com' && name === `${env.PEROTTINO_PROJECT_AWS_PREFIX}game`
    && name.length <= 64 && /^[a-z0-9-]+$/.test(name) && scope && scoped['factory:s'] === scope && scoped['perottino:assessment'] === scope,
  'Game mapping or scope differs from the intended target');
  const role = env.PEROTTINO_PROJECT_RUNTIME_ROLE_ARN;
  must(/^[a-z]{2}-[a-z]+-\d$/.test(env.AWS_REGION ?? ''), 'Missing region');
  const identity = aws('sts', 'get-caller-identity', {});
  must(role?.startsWith(`arn:aws:iam::${identity.Account}:role/`), 'Runtime role account differs from current account');
  const build = git('rev-parse', 'HEAD');
  const branch = git('symbolic-ref', '--short', 'HEAD');
  const author = git('show', '-s', '--format=%an', 'HEAD');
  const origin = git('remote', 'get-url', 'origin');
  must(origin === `https://github.com/${scoped['factory:source-repo']}.git`, 'Checkout origin differs from configured project repository');
  must(/^live2d\/[a-z0-9][a-z0-9/-]*$/.test(branch) && /^[\p{L}\p{N} ._-]{1,100}$/u.test(author), 'Expected a Live2D branch and recorded Git author');
  must(!git('status', '--porcelain', '--', '.'), 'The deployable files must match their Git revision');

  const ownership = { ...scoped, 'perottino:site': host, 'perottino:component': 'lantern-relay', 'perottino:release-stage': 'preview' };
  const stack = aws('cloudformation', 'describe-stacks', { StackName: name }, noStack)?.Stacks?.[0];
  const lambda = aws('lambda', 'get-function-configuration', { FunctionName: name }, noFunction);
  const group = `/aws/lambda/${name}`;
  const groupPresent = aws('logs', 'describe-log-groups', { logGroupNamePrefix: group }).logGroups?.some(g => g.logGroupName === group);
  if (stack) {
    must(stack.StackName === name && stack.StackId.startsWith(`arn:aws:cloudformation:${env.AWS_REGION}:${identity.Account}:stack/${name}/`)
      && matches(toObject(stack.Tags ?? []), ownership), 'Refusing unrelated stack');
    must(['CREATE_COMPLETE', 'UPDATE_COMPLETE', 'UPDATE_ROLLBACK_COMPLETE'].includes(stack.StackStatus), `Reconcile existing stack before any change (${stack.StackStatus})`);
    must(lambda?.FunctionArn && groupPresent, 'Owned stack has unexpected missing resources; reconcile it first');
    must(matches(aws('lambda', 'list-tags', { Resource: lambda.FunctionArn })?.Tags, ownership), 'Refusing unrelated function');
    must(matches(aws('logs', 'list-tags-log-group', { logGroupName: group })?.tags, ownership), 'Refusing unrelated log group');
  } else {
    must(!lambda && !groupPresent, 'Refusing to adopt an existing function or log group');
  }
  must(operation === 'plan' || (operation === 'create' ? !stack : !!stack), 'Explicit operation does not match observed resources');
  const stamp = new Date();
  const original = stack ? toObject(stack.Tags ?? []) : {
    'factory:created-by': 'sora-bell', 'factory:created-at': stamp.toISOString(), 'factory:creation-run-id': run,
    'factory:source-commit': build, 'factory:source-branch': branch, 'factory:source-author': author,
  };
  const tags = { ...original, ...ownership, Name: name, 'factory:last-source-commit': build,
    'factory:last-source-branch': branch, 'factory:last-source-author': author, 'factory:last-run-id': run,
    'factory:expires-at': new Date(+stamp + 7 * 86_400_000).toISOString() };
  const TemplateBody = JSON.stringify(template({ build, name, role, tags }));
  console.log(JSON.stringify({ operation, build, branch, stack: name, current: stack?.StackStatus ?? 'absent', region: env.AWS_REGION, host, templateBytes: Buffer.byteLength(TemplateBody) }));
  if (operation === 'plan') return;
  const result = aws('cloudformation', operation + '-stack', { StackName: name, TemplateBody, Tags: entries(tags), ClientRequestToken: `live2d-${run}` });
  console.log(JSON.stringify(result));
}
try { main(); } catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
