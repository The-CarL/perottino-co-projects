"""Render tested CommonJS source into a CloudFormation inline Lambda package."""
import argparse
import json
from pathlib import Path

root = Path(__file__).resolve().parent
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--pilot', action='store_true', help='Render the separate room pilot stack')
args = parser.parse_args()
spec = json.loads((root / 'template.json').read_text())
page = spec['Resources']['Page']['Properties']
if args.pilot:
    spec['Description'] = 'Game Night private four-seat Secret Pick pilot'
    spec['Parameters']['PilotKey'] = {'Type': 'String', 'NoEcho': True, 'AllowedPattern': '[0-9a-f]{64}'}
    spec['Parameters']['PublishPilot'] = {'Type': 'String', 'Default': 'false', 'AllowedValues': ['false', 'true']}
    spec['Conditions'] = {'PublishPilotUrl': {'Fn::Equals': [{'Ref': 'PublishPilot'}, 'true']}}
    for name in ('PublicUrl', 'AllowPublicUrl', 'AllowViaUrlOnly'):
        spec['Resources'][name]['Condition'] = 'PublishPilotUrl'
    spec['Outputs']['Url']['Condition'] = 'PublishPilotUrl'
    spec['Resources']['Rooms'] = {'Type': 'AWS::DynamoDB::Table', 'Properties': {
        'TableName': {'Ref': 'AWS::StackName'},
        'AttributeDefinitions': [{'AttributeName': 'id', 'AttributeType': 'S'}],
        'KeySchema': [{'AttributeName': 'id', 'KeyType': 'HASH'}],
        'BillingMode': 'PROVISIONED', 'ProvisionedThroughput': {'ReadCapacityUnits': 3, 'WriteCapacityUnits': 3},
        'TimeToLiveSpecification': {'AttributeName': 'expiresAt', 'Enabled': True},
    }}
    page['Environment']['Variables'].update(GAME_NIGHT_TABLE={'Ref': 'Rooms'}, GAME_NIGHT_PILOT_KEY={'Ref': 'PilotKey'})
    sources = []
    for name in ('ui', 'rooms', 'dynamo', 'pilot'):
        source = (root / f'{name}.js').read_text()
        sources.append(f'  "./{name}": (require, exports) => {{\n{source}\n  }},')
    page['Code']['ZipFile'] = '\n'.join([
        'const modules = {', *sources, '};', 'const cache = Object.create(null);',
        'const load = name => {',
        '  if (!Object.hasOwn(modules, name)) return require(name);',
        '  if (!Object.hasOwn(cache, name)) modules[name](load, cache[name] = {});',
        '  return cache[name];', '};', 'exports.handler = load("./pilot").handler;',
    ])
else:
    page['Code']['ZipFile'] = (root / 'index.js').read_text()
print(json.dumps(spec))
