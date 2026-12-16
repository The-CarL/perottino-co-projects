'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const template = require('../guest-table.json');

test('static stack requires the exact resolved world table name', () => {
  assert.equal(template.AWSTemplateFormatVersion, '2010-09-09');
  assert.equal(Object.hasOwn(template, 'Transform'), false);
  assert.deepEqual(Object.keys(template.Parameters), ['TableName']);
  const { TableName } = template.Parameters;
  assert.equal(TableName.Type, 'String');
  assert.equal(Object.hasOwn(TableName, 'Default'), false);
  assert.equal(TableName.MaxLength, 255);
  const pattern = new RegExp(TableName.AllowedPattern);
  assert.match('example-lantern-world-disposable', pattern);
  for (const invalid of [
    '', 'lantern-world-disposable', 'example-lantern-world-',
    'example-solo-preview', 'example-lantern-world-test/other',
  ]) {
    assert.doesNotMatch(invalid, pattern);
  }
});

test('stack provisions only the protected, retained on-demand world table', () => {
  assert.deepEqual(template.Resources, {
    GuestWorldTable: {
      Type: 'AWS::DynamoDB::Table',
      DeletionPolicy: 'Retain',
      UpdateReplacePolicy: 'Retain',
      Properties: {
        TableName: { Ref: 'TableName' },
        AttributeDefinitions: [{ AttributeName: 'roomKey', AttributeType: 'S' }],
        KeySchema: [{ AttributeName: 'roomKey', KeyType: 'HASH' }],
        BillingMode: 'PAY_PER_REQUEST',
        OnDemandThroughput: { MaxReadRequestUnits: 240, MaxWriteRequestUnits: 600 },
        DeletionProtectionEnabled: true,
        // No explicit Tags to override stack tags; omit optional table features,
        // including SSESpecification so the default DynamoDB-owned key is used.
      },
    },
  });
});

test('outputs identify the actual table for app configuration and ownership checks', () => {
  assert.deepEqual(template.Outputs.WorldTableName.Value, { Ref: 'GuestWorldTable' });
  assert.deepEqual(template.Outputs.WorldTableArn.Value, { 'Fn::GetAtt': ['GuestWorldTable', 'Arn'] });
});
