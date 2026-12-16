import { readFileSync, writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';

const assetDefinitions = [
  ['/', 'text/html; charset=utf-8', 'index.html'],
  ['/style.css', 'text/css; charset=utf-8', 'style.css'],
  ['/game.js', 'text/javascript; charset=utf-8', 'game.js'],
];

export function bundledHandler(build) {
  if (!/^[a-f0-9]{40}$/.test(build)) throw new Error('Expected full Git SHA');
  const assets = assetDefinitions.map(([url, type, filename]) => [url, [type, readFileSync(new URL(`./public/${filename}`, import.meta.url), 'utf8')]]);
  const core = readFileSync(new URL('./handler.cjs', import.meta.url), 'utf8');
  const compressed = gzipSync(JSON.stringify(assets)).toString('base64');
  return `${core}\nconst assets = JSON.parse(require('node:zlib').gunzipSync(Buffer.from(${JSON.stringify(compressed)}, 'base64')).toString('utf8'));\nexports.handler = createHandler(assets, ${JSON.stringify(build)});\n`;
}

const tagsList = tags => Object.entries(tags).map(([Key, Value]) => ({ Key, Value }));

export function template({ build, role, name, tags }) {
  const Tags = tagsList(tags);
  const doc = {
    AWSTemplateFormatVersion: '2010-09-09',
    Description: 'Lantern Relay read-only solo preview origin',
    Resources: {
      PreviewLogs: { Type: 'AWS::Logs::LogGroup', Properties: { LogGroupName: `/aws/lambda/${name}`, RetentionInDays: 7, Tags } },
      Page: { Type: 'AWS::Lambda::Function', DependsOn: 'PreviewLogs', Properties: {
        FunctionName: name, Role: role, Runtime: 'nodejs22.x', Handler: 'index.handler',
        MemorySize: 128, Timeout: 3, ReservedConcurrentExecutions: 5, Tags,
        Code: { ZipFile: bundledHandler(build) },
      } },
      PublicUrl: { Type: 'AWS::Lambda::Url', Properties: { AuthType: 'NONE', TargetFunctionArn: { 'Fn::GetAtt': ['Page', 'Arn'] } } },
      AllowPublicUrl: { Type: 'AWS::Lambda::Permission', DependsOn: 'PublicUrl', Properties: {
        FunctionName: { Ref: 'Page' }, Principal: '*', Action: 'lambda:InvokeFunctionUrl', FunctionUrlAuthType: 'NONE',
      } },
      AllowViaUrlOnly: { Type: 'AWS::Lambda::Permission', DependsOn: 'AllowPublicUrl', Properties: {
        FunctionName: { Ref: 'Page' }, Principal: '*', Action: 'lambda:InvokeFunction', InvokedViaFunctionUrl: true,
      } },
    },
    Outputs: { Url: { Value: { 'Fn::GetAtt': ['PublicUrl', 'FunctionUrl'] } } },
  };
  if (Buffer.byteLength(JSON.stringify(doc)) > 51_200) throw new Error('Inline template exceeds CloudFormation request limit');
  return doc;
}

if (process.argv[1] === new URL(import.meta.url).pathname) {
  const [, , operation, build, output] = process.argv;
  if (operation !== 'bundle' || !output) throw new Error('Usage: node build.mjs bundle <sha> <output.cjs>');
  writeFileSync(output, bundledHandler(build));
}
