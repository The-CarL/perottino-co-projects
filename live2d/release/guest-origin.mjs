import { bundleGuest } from './bundle.mjs';

// Same logical IDs, function name, URL target and invoke policy as the
// managed solo-preview stack. The table has its own rollback lifecycle.
export function guestOriginTemplate({ build, assetDir, role, name, tableName, canonicalOrigin, tags }) {
  const origin = new URL(canonicalOrigin);
  if (origin.protocol !== 'https:' || origin.origin !== canonicalOrigin ||
      !/^[a-z0-9-]{1,64}$/.test(name ?? '') ||
      !/^[A-Za-z0-9_.-]{3,255}$/.test(tableName ?? '') ||
      !/^arn:aws:iam::\d{12}:role\/[A-Za-z0-9_+=,.@/-]+$/.test(role ?? '') ||
      !tags || typeof tags !== 'object' || Object.keys(tags).length === 0) {
    throw new TypeError('Expected the verified origin, function, table, execution role and ownership tags');
  }
  const Tags = Object.entries(tags).map(([Key, Value]) => ({ Key, Value }));
  const doc = {
    AWSTemplateFormatVersion: '2010-09-09',
    Description: 'Lantern Relay shared-guest origin (accounts disabled)',
    Resources: {
      PreviewLogs: { Type: 'AWS::Logs::LogGroup', Properties: {
        LogGroupName: `/aws/lambda/${name}`, RetentionInDays: 7, Tags,
      } },
      Page: { Type: 'AWS::Lambda::Function', DependsOn: 'PreviewLogs', Properties: {
        FunctionName: name, Role: role, Runtime: 'nodejs22.x', Handler: 'index.handler',
        MemorySize: 128, Timeout: 8, ReservedConcurrentExecutions: 8, Tags,
        Environment: { Variables: { LANTERN_PLAY_ORIGIN: canonicalOrigin, LANTERN_WORLD_TABLE: tableName } },
        Code: { ZipFile: bundleGuest({ build, assetDir }) },
      } },
      PublicUrl: { Type: 'AWS::Lambda::Url', Properties: {
        AuthType: 'NONE', TargetFunctionArn: { 'Fn::GetAtt': ['Page', 'Arn'] },
      } },
      AllowPublicUrl: { Type: 'AWS::Lambda::Permission', DependsOn: 'PublicUrl', Properties: {
        FunctionName: { Ref: 'Page' }, Principal: '*', Action: 'lambda:InvokeFunctionUrl', FunctionUrlAuthType: 'NONE',
      } },
      AllowViaUrlOnly: { Type: 'AWS::Lambda::Permission', DependsOn: 'AllowPublicUrl', Properties: {
        FunctionName: { Ref: 'Page' }, Principal: '*', Action: 'lambda:InvokeFunction', InvokedViaFunctionUrl: true,
      } },
    },
    Outputs: { Url: { Value: { 'Fn::GetAtt': ['PublicUrl', 'FunctionUrl'] } } },
  };
  if (Buffer.byteLength(JSON.stringify(doc)) > 51_200) {
    throw new Error('Inline stack template exceeds 51,200 bytes; use a reviewed private artifact path instead');
  }
  return doc;
}
