import assert from 'node:assert/strict';
import { test } from 'node:test';
import { template as previewTemplate } from '../../preview/build.mjs';
import { guestOriginTemplate } from '../guest-origin.mjs';

const common = {
  build: '78f9311eaaec29071a769e472c9de7f324d1dd9a',
  name: 'owned-game',
  role: 'arn:aws:iam::000000000000:role/owned-runtime',
  tableName: 'owned-lantern-world-game',
  canonicalOrigin: 'https://game.example.test',
  tags: { 'factory:project-id': 'test' },
};
const bucketPrefix = 'owned-';
const artifact = {
  bucket: 'owned-private-artifacts',
  key: `lantern-relay/guest/${common.build}.zip`,
  version: '3HL4kqtJlcpXroDTDmJ+rmSpXd3dIbrH/1=',
};
const config = { ...common, bucketPrefix, s3Artifact: artifact };
const expectedCode = { S3Bucket: artifact.bucket, S3Key: artifact.key, S3ObjectVersion: artifact.version };

test('S3 mode emits only the exact bucket, build key and opaque version without local assets', () => {
  const code = overrides => guestOriginTemplate({ ...config, ...overrides }).Resources.Page.Properties.Code;
  assert.deepEqual(code(), expectedCode);
  const version = 'Different.Version+2/==';
  assert.deepEqual(code({ s3Artifact: { ...artifact, version } }), { ...expectedCode, S3ObjectVersion: version });
});

test('rejects absent, mixed or incomplete code selection instead of falling back', () => {
  assert.throws(() => guestOriginTemplate(common), /asset directory/);
  assert.throws(() => guestOriginTemplate({ ...common, bucketPrefix }), /bucketPrefix requires an s3Artifact/);
  for (const assetDir of ['/not-used', '', null]) {
    assert.throws(() => guestOriginTemplate({ ...config, assetDir }), /not both/);
  }
  for (const s3Artifact of [null, false, '', [], {}, Object.create(artifact), { ...artifact, version: undefined }]) {
    assert.throws(() => guestOriginTemplate({ ...config, s3Artifact }), /descriptor|version ID/);
  }
  assert.throws(() => guestOriginTemplate({ ...config, assetDir: '/not-used', s3Artifact: null }), /not both/);
});

test('rejects missing prefixes, unscoped buckets and invalid S3 bucket names', () => {
  for (const invalid of [undefined, null, '', ' ', 'Owned-', 'other-']) {
    assert.throws(() => guestOriginTemplate({ ...config, bucketPrefix: invalid }), /reserved bucket prefix/);
  }
  for (const bucket of [
    undefined, null, { Ref: 'ArtifactBucket' }, 'elsewhere-owned-artifacts', 'owned-Artifacts',
    'owned-archive/path', 'owned-a..b', 'owned-artifacts\n', 'owned-artifacts--x-s3',
    `owned-${'a'.repeat(58)}`,
  ]) {
    assert.throws(() => guestOriginTemplate({ ...config, s3Artifact: { ...artifact, bucket } }), /reserved bucket prefix/);
  }
});

test('requires a full build SHA and the literal guest ZIP key for that build', () => {
  for (const build of [undefined, 'short', common.build.toUpperCase(), [common.build]]) {
    assert.throws(() => guestOriginTemplate({ ...config, build }), /full Git SHA/);
  }
  assert.throws(() => guestOriginTemplate({ ...config, build: '0'.repeat(40) }), /exact guest S3 artifact key/);
  for (const key of [
    null, { Ref: 'ArtifactKey' }, `/${artifact.key}`, `${artifact.key}?versionId=x`, `${artifact.key} `,
    `lantern-relay/guest/../guest/${common.build}.zip`, `lantern-relay/guest/${common.build}.ZIP`,
  ]) {
    assert.throws(() => guestOriginTemplate({ ...config, s3Artifact: { ...artifact, key } }), /exact guest S3 artifact key/);
  }
});

test('rejects unpinned, blank, whitespace or control-bearing object versions', () => {
  for (const version of [
    null, false, 1, { Ref: 'ArtifactVersion' }, '', 'null', 'latest', ' ', ' version', 'ver sion', 'version\n',
    'ver\tsion', 'ver\u0000sion', 'ver\u007fsion', 'ver\u0080sion', 'ver\u00a0sion', 'ver\u200bsion',
    'é'.repeat(513),
  ]) {
    assert.throws(() => guestOriginTemplate({ ...config, s3Artifact: { ...artifact, version } }), /pinned S3 object version ID/);
  }
});

test('S3 mode preserves the preview mapping, logging, invoke restrictions and guest Lambda settings', () => {
  const preview = previewTemplate(common);
  const guest = guestOriginTemplate(config);
  const { Page: previewPage, ...previewResources } = preview.Resources;
  const { Page: guestPage, ...guestResources } = guest.Resources;
  assert.deepEqual(guestResources, previewResources);
  assert.deepEqual(guest.Outputs, preview.Outputs);
  assert.deepEqual(guestPage, {
    ...previewPage,
    Properties: {
      ...previewPage.Properties,
      Runtime: 'nodejs22.x',
      Handler: 'index.handler',
      Timeout: 8,
      ReservedConcurrentExecutions: 8,
      Environment: { Variables: {
        LANTERN_PLAY_ORIGIN: common.canonicalOrigin, LANTERN_WORLD_TABLE: common.tableName,
      } },
      Code: expectedCode,
    },
  });
  assert.ok(Buffer.byteLength(JSON.stringify(guest)) < 51_200);
});

test('S3 mode still fails if the CloudFormation template body exceeds 51,200 bytes', () => {
  const oversizedTags = Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`tag-${i}`, 'é'.repeat(256)]));
  assert.throws(() => guestOriginTemplate({ ...config, tags: oversizedTags }), /template exceeds 51,200 bytes/);
});
