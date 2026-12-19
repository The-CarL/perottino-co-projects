"""Optional, project-owned ECS workload role for matching owned application secrets."""
import json
import re
from uuid import uuid4

from provision import REGION, aws, check_tags, env, tags

KIND = 'identity-workload'


def path():
    return f'/factory/{env("AWS_SCOPE")}/work/'


def name_pattern():
    prefix = env('AWS_PREFIX')
    size = min(16, 63 - len(prefix))
    assert size > 0
    return re.escape(prefix) + f'e[0-9a-f]{{{size}}}'


def trust(s):
    account = s['account']
    # ECS does not support a cluster-specific SourceArn in a task role trust.
    return {'Version': '2012-10-17', 'Statement': [{
        'Effect': 'Allow', 'Principal': {'Service': 'ecs-tasks.amazonaws.com'},
        'Action': 'sts:AssumeRole',
        'Condition': {'StringEquals': {'aws:SourceAccount': account},
                      'ArnLike': {'aws:SourceArn': f'arn:aws:ecs:{REGION}:{account}:*'}},
    }]}


def verify(s, definition, *, allow_unattached=False):
    assert set(definition) == {'arn', 'id', 'name', 'created_for'}
    name = definition['name']
    assert re.fullmatch(name_pattern(), name), 'Unexpected ECS workload role name'
    assert definition['arn'] == f'arn:aws:iam::{s["account"]}:role{path()}{name}'
    assert re.fullmatch('[0-9a-f]{40}', definition['created_for'])
    role = aws('iam', 'get-role', {'RoleName': name})['Role']
    assert role['RoleId'] == definition['id'] and role['Arn'] == definition['arn'] and role['Path'] == path()
    check_tags(role['Tags'], KIND)
    assert {'Key': 'iron:commit', 'Value': definition['created_for']} in role['Tags']
    assert role['PermissionsBoundary']['PermissionsBoundaryArn'] == env('ROLE_BOUNDARY_ARN')
    assert role['AssumeRolePolicyDocument'] == trust(s), 'ECS task trust policy mismatch'
    body = aws('iam', 'list-attached-role-policies', {'RoleName': name})
    assert not body.get('IsTruncated')
    actual = [p['PolicyArn'] for p in body['AttachedPolicies']]
    inline = aws('iam', 'list-role-policies', {'RoleName': name})
    assert not inline['PolicyNames'] and not inline.get('IsTruncated')
    expected = [env('ROLE_POLICY_ARN')]
    assert actual == expected or (allow_unattached and not actual), 'Unexpected attached policies'
    return bool(actual)


def ensure(deploy, source, initial_identity):
    assert re.fullmatch('[0-9a-f]{40}', source)
    # Caller has already verified identity ownership, origin and reviewed source.
    assert 'IRON_IDENTITY_CLIENT_SECRET_ARN' in initial_identity
    s = deploy.state
    definition = s.get('identity_workload_role')
    if not definition:
        prefix = env('AWS_PREFIX')
        name = prefix + 'e' + uuid4().hex[:min(16, 63 - len(prefix))]
        assert re.fullmatch(name_pattern(), name)
        item = aws('iam', 'create-role', {
            'RoleName': name, 'Path': path(), 'AssumeRolePolicyDocument': json.dumps(trust(s)),
            'PermissionsBoundary': env('ROLE_BOUNDARY_ARN'), 'Description': 'Iron Meridian ECS application task role',
            'Tags': tags(KIND) + [{'Key': 'iron:commit', 'Value': source}],
        })['Role']
        definition = deploy.save('identity_workload_role', {
            'name': name, 'id': item['RoleId'], 'arn': item['Arn'], 'created_for': source,
        })
    if not verify(s, definition, allow_unattached=True):
        aws('iam', 'attach-role-policy', {'RoleName': definition['name'], 'PolicyArn': env('ROLE_POLICY_ARN')})
        verify(s, definition)
    return definition['arn']
