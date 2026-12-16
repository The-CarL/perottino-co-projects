import { bundleGuest } from './bundle.mjs';

function pinnedGuestCode(build, artifact, bucketPrefix) {
  if (typeof build !== 'string' || !/^[a-f0-9]{40}$/.test(build)) {
    throw new TypeError('Expected full Git SHA');
  }
  if (!artifact || typeof artifact !== 'object' || Array.isArray(artifact) ||
      !['bucket', 'key', 'version'].every(field => Object.hasOwn(artifact, field))) {
    throw new TypeError('Expected an S3 artifact descriptor with bucket, key and version');
  }
  const { bucket, key, version } = artifact;
  // The caller supplies the trusted project prefix; this only validates the
  // name, not ownership, Region, privacy or versioning of the real bucket.
  if (typeof bucketPrefix !== 'string' || !bucketPrefix ||
      typeof bucket !== 'string' || !bucket.startsWith(bucketPrefix) ||
      !/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bucket) ||
      bucket.includes('..') || /^(?:\d+\.){3}\d+$/.test(bucket) ||
      /^(?:xn--|sthree-|amzn-s3-demo-)|(?:-s3alias|--ol-s3|\.mrap|--x-s3|--table-s3)$/.test(bucket)) {
    throw new TypeError('Expected an S3 bucket in the reserved bucket prefix');
  }
  if (key !== `lantern-relay/guest/${build}.zip`) {
    throw new TypeError('Expected the exact guest S3 artifact key for this build');
  }
  // S3 uses "null" for an unversioned object. Otherwise the pin is opaque:
  // do not trim, encode or normalize it.
  if (typeof version !== 'string' || !version || /^(?:null|latest)$/i.test(version) ||
      /[\s\p{Cc}\p{Cf}]/u.test(version) || Buffer.byteLength(version) > 1024) {
    throw new TypeError('Expected a pinned S3 object version ID');
  }
  return { S3Bucket: bucket, S3Key: key, S3ObjectVersion: version };
}

// Same logical IDs, function name, URL target and invoke policy as the
// managed solo-preview stack. The table has its own rollback lifecycle.
export function guestOriginTemplate({
  build, assetDir, s3Artifact, bucketPrefix, role, name, tableName, canonicalOrigin, tags,
}) {
  const origin = new URL(canonicalOrigin);
  if (origin.protocol !== 'https:' || origin.origin !== canonicalOrigin ||
      !/^[a-z0-9-]{1,64}$/.test(name ?? '') ||
      !/^[A-Za-z0-9_.-]{3,255}$/.test(tableName ?? '') ||
      !/^arn:aws:iam::\d{12}:role\/[A-Za-z0-9_+=,.@/-]+$/.test(role ?? '') ||
      !tags || typeof tags !== 'object' || Object.keys(tags).length === 0) {
    throw new TypeError('Expected the verified origin, function, table, execution role and ownership tags');
  }
  const useS3 = s3Artifact !== undefined;
  if (useS3 && assetDir !== undefined) {
    throw new TypeError('Use either assetDir or s3Artifact, not both');
  }
  if (!useS3 && bucketPrefix !== undefined) {
    throw new TypeError('bucketPrefix requires an s3Artifact descriptor');
  }
  const Code = useS3
    ? pinnedGuestCode(build, s3Artifact, bucketPrefix)
    : { ZipFile: bundleGuest({ build, assetDir }) };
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
        Code,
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
    if (useS3) throw new Error('Stack template exceeds 51,200 bytes');
    throw new Error('Inline stack template exceeds 51,200 bytes; use a reviewed private artifact path instead');
  }
  return doc;
}
