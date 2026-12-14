'use strict';
const fs = require('node:fs');
const path = require('node:path');
const template = require('./stack-base.json');
template.Description = 'Time-boxed anonymous party-room feasibility slice; use project-prefixed stack naming and release tags.';
Object.assign(template.Parameters, {
  RoomToken: { Type: 'String', NoEcho: true, AllowedPattern: '[a-f0-9]{32}' },
  ExpiresAtMs: { Type: 'String', AllowedPattern: '[0-9]{13}' }
});
const read = (file) => fs.readFileSync(path.join(__dirname, file), 'utf8');
const bundle = read('index.js')
  .replace("require('./page')", () => JSON.stringify(require('./page')))
  .replace("require('./client')", () => JSON.stringify(require('./client')));
new (require('node:vm').Script)(bundle, { filename: 'index.js' });
const ref = (name) => ({ Ref: name });
Object.assign(template.Resources.Page.Properties, {
  Code: { ZipFile: bundle },
  Environment: { Variables: { TABLE: ref('Roster'), ROOM_TOKEN: ref('RoomToken'), EXPIRES_AT: ref('ExpiresAtMs') } }
});
template.Resources.Roster = {
  Type: 'AWS::DynamoDB::Table',
  Properties: {
    TableName: ref('AWS::StackName'), BillingMode: 'PAY_PER_REQUEST',
    AttributeDefinitions: [{ AttributeName: 'pk', AttributeType: 'S' }],
    KeySchema: [{ AttributeName: 'pk', KeyType: 'HASH' }]
  }
};
process.stdout.write(JSON.stringify(template, null, 2) + '\n');
