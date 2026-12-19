#!/usr/bin/env python3
"""Register, replace, verify and publish exact Iron Meridian revisions (no secrets accepted)."""
import argparse
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import re
import socket
import subprocess
import time

from probe import probe
from provision import ALB_ATTRIBUTES, APP, HOST, ORIGIN, PORT, REGION, Deployment, aws, check_tags, env, operation_lock, tags
import workload_role

IDENTITY_KEYS = {'IRON_IDENTITY_POOL_ID', 'IRON_IDENTITY_CLIENT_ID', 'IRON_IDENTITY_CLIENT_SECRET_ARN',
                 'IRON_IDENTITY_TABLE', 'IRON_IDENTITY_TRUST_ALB'}
AR = 'TaskDefinitionArn'
APP_ROOT = Path(__file__).resolve().parents[1]


def utc_now():
    return datetime.now(timezone.utc).isoformat(timespec='seconds')


def confirm_bindings(s):
    """Re-check owned dependencies and the specific exposure graph before ECS writes."""
    subnets = [s['subnet1'], s['subnet2']]
    by_arn = {s['alb']: 'alb', s['targets']: 'targets', s['https']: 'https'}
    reads = {
        'vpc': ('ec2', 'describe-vpcs', {'VpcIds': [s['vpc']]}),
        'subnets': ('ec2', 'describe-subnets', {'SubnetIds': subnets}),
        'sg': ('ec2', 'describe-security-groups', {'GroupIds': [s['task_sg'], s['alb_sg']]}),
        'tags': ('elbv2', 'describe-tags', {'ResourceArns': list(by_arn)}),
        'alb': ('elbv2', 'describe-load-balancers', {'LoadBalancerArns': [s['alb']]}),
        'attrs': ('elbv2', 'describe-load-balancer-attributes', {'LoadBalancerArn': s['alb']}),
        'tg': ('elbv2', 'describe-target-groups', {'TargetGroupArns': [s['targets']]}),
        'listeners': ('elbv2', 'describe-listeners', {'LoadBalancerArn': s['alb']}),
        'rules': ('elbv2', 'describe-rules', {'ListenerArn': s['https']}),
        'cluster': ('ecs', 'describe-clusters', {'clusters': [s['cluster']], 'include': ['TAGS']}),
    }
    with ThreadPoolExecutor(max_workers=5) as pool:
        operations = {key: pool.submit(aws, *call) for key, call in reads.items()}
        observed = {key: op.result() for key, op in operations.items()}
    vpc, = observed['vpc']['Vpcs']
    check_tags(vpc['Tags'], 'vpc')
    items = observed['subnets']['Subnets']
    assert {i['SubnetId'] for i in items} == set(subnets) and len({i['AvailabilityZone'] for i in items}) == 2
    for i in items:
        check_tags(i['Tags'], 'subnet1' if i['SubnetId'] == subnets[0] else 'subnet2')
        assert i['VpcId'] == s['vpc']
    items = observed['sg']['SecurityGroups']
    assert {i['GroupId'] for i in items} == {s['task_sg'], s['alb_sg']}
    for i in items:
        is_task = i['GroupId'] == s['task_sg']
        check_tags(i['Tags'], 'task_sg' if is_task else 'alb_sg')
        assert i['VpcId'] == s['vpc']
        inbound, = i['IpPermissions']
        assert inbound['IpProtocol'] == 'tcp' and not inbound.get('Ipv6Ranges') and not inbound.get('PrefixListIds')
        if is_task:
            assert inbound['FromPort'] == inbound['ToPort'] == PORT and not inbound.get('IpRanges')
            source, = inbound['UserIdGroupPairs']
            assert source['GroupId'] == s['alb_sg']
        else:
            assert inbound['FromPort'] == inbound['ToPort'] == 443 and not inbound.get('UserIdGroupPairs')
            cidr, = inbound['IpRanges']
            assert cidr['CidrIp'] == '0.0.0.0/0'
    for row in observed['tags']['TagDescriptions']:
        check_tags(row['Tags'], by_arn.pop(row['ResourceArn']))
    assert not by_arn
    a, = observed['alb']['LoadBalancers']
    assert a['State']['Code'] == 'active' and a['VpcId'] == s['vpc'] and a['DNSName'] == s['alb_dns']
    assert a['Scheme'] == 'internet-facing' and a['Type'] == 'application'
    assert a['SecurityGroups'] == [s['alb_sg']] and {zone['SubnetId'] for zone in a['AvailabilityZones']} == set(subnets)
    attrs = {item['Key']: item['Value'] for item in observed['attrs']['Attributes']}
    assert all(attrs.get(k) == v for k, v in ALB_ATTRIBUTES.items()), 'ALB header/connection attributes drifted'
    t, = observed['tg']['TargetGroups']
    assert t['LoadBalancerArns'] == [s['alb']] and t['VpcId'] == s['vpc'] and t['HealthCheckPath'] == '/healthz'
    assert t['TargetType'] == 'ip' and t['Port'] == PORT and t['Protocol'] == 'HTTP'
    l, = observed['listeners']['Listeners']
    assert l['ListenerArn'] == s['https'] and l['Protocol'] == 'HTTPS' and l['Port'] == 443
    assert l['Certificates'][0]['CertificateArn'] == env('CERTIFICATE_ARN')
    action, = l['DefaultActions']
    assert action['Type'] == 'forward' and action['TargetGroupArn'] == s['targets']
    rule, = observed['rules']['Rules']
    assert rule['IsDefault'] is True and rule['Actions'] == l['DefaultActions']
    c, = observed['cluster']['clusters']
    assert c['clusterArn'] == s['cluster'] and c['clusterName'] == s['name'] and c['status'] == 'ACTIVE'
    check_tags(c['tags'], 'cluster', lowercase=True)


def verify_owned_identity(value):
    """Allow ownership-tagged Identity lead dependencies only; never fetch any secret value."""
    expected = json.loads(env('AWS_TAGS'))
    def owned(actual):
        assert all(actual.get(k) == v for k, v in expected.items()), 'Identity dependency ownership mismatch'
        assert actual.get('perottino:application') == APP, 'Identity dependency not labeled Iron Meridian'
    table_name = value['IRON_IDENTITY_TABLE']
    assert table_name.startswith(env('AWS_PREFIX'))
    pool_id, client_id = value['IRON_IDENTITY_POOL_ID'], value['IRON_IDENTITY_CLIENT_ID']
    assert pool_id.startswith(REGION + '_')
    arn = value['IRON_IDENTITY_CLIENT_SECRET_ARN']
    def table_tags():
        table = aws('dynamodb', 'describe-table', {'TableName': table_name}, query='Table.{Arn:TableArn,Status:TableStatus}')
        assert table['Status'] == 'ACTIVE'
        return {t['Key']: t['Value'] for t in aws('dynamodb', 'list-tags-of-resource', {'ResourceArn': table['Arn']})['Tags']}
    with ThreadPoolExecutor(max_workers=4) as work:
        dynamo = work.submit(table_tags)
        pool = work.submit(aws, 'cognito-idp', 'describe-user-pool', {'UserPoolId': pool_id}, query='UserPool.UserPoolTags')
        client = work.submit(aws, 'cognito-idp', 'describe-user-pool-client', {'UserPoolId': pool_id, 'ClientId': client_id},
                             query='UserPoolClient.{Id:ClientId,Pool:UserPoolId}')
        desc = work.submit(aws, 'secretsmanager', 'describe-secret', {'SecretId': arn}, query='{Arn:ARN,Tags:Tags,DeletedDate:DeletedDate}')
    owned(dynamo.result())
    owned(pool.result())
    assert client.result() == {'Id': client_id, 'Pool': pool_id}
    secret = desc.result()
    assert secret['Arn'] == arn and secret['DeletedDate'] is None
    owned({t['Key']: t['Value'] for t in secret['Tags']})
    assert value['IRON_IDENTITY_TRUST_ALB'] == '1'


def read_config(d, path, grant_path=None):
    value = json.loads(Path(path).read_text())
    assert isinstance(value, dict) and set(value) == IDENTITY_KEYS, 'Expected only exact named Identity environment fields'
    for v in value.values():
        assert isinstance(v, str) and 0 < len(v) < 256 and re.fullmatch(r'[\w:/.-]+', v), 'Config must be public resource identifiers only'
    a = value['IRON_IDENTITY_CLIENT_SECRET_ARN']
    assert a.startswith(f'arn:aws:secretsmanager:{REGION}:{d.state["account"]}:secret:{env("SECRET_PREFIX")}'), 'Unexpected application secret ARN'
    verify_owned_identity(value)
    if grant_path:
        grant = json.loads(Path(grant_path).read_text())
        assert set(grant) == {'pool_id', 'owner_subject', 'verified_handoff'}
        assert grant['pool_id'] == value['IRON_IDENTITY_POOL_ID'], 'Grant is not for the configured pool'
        assert re.fullmatch(r'[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}', grant['owner_subject']), 'Invalid Cognito subject'
        assert re.fullmatch(r'[A-Za-z0-9_.:/-]{1,180}', grant['verified_handoff']), 'Expected a verified Identity handoff reference'
        value['IRON_IDENTITY_ADMIN_SUB'] = grant['owner_subject']
    return value


def release_record(d, arn):
    r = d.state.get('releases', {}).get(arn)
    assert r, 'Requested task definition not in inventory'
    return r


def register(d, commit, image, mode, config_path, grant_path, use_owned_role=False):
    s = d.state
    assert mode != 'production' or use_owned_role or 'identity_workload_role' not in s, \
        'An owned Identity workload role is recorded; use --use-owned-identity-role rather than silently reverting'
    assert re.fullmatch('[0-9a-f]{40}', commit), 'Use exact Git commit'
    assert re.fullmatch(re.escape(s['repository']) + r'@sha256:[0-9a-f]{64}', image), 'Use exact digest in recorded ECR repository'
    path = 'infra/smoke.mjs' if mode == 'smoke' else 'app.mjs'
    local_path = APP_ROOT.relative_to(subprocess.check_output(['git', '-C', str(APP_ROOT), 'rev-parse', '--show-toplevel'], text=True).strip()) / path
    subprocess.run(['git', '-C', str(APP_ROOT), 'cat-file', '-e', f'{commit}:{local_path}'], check=True)
    if mode == 'production':
        subprocess.run(['git', '-C', str(APP_ROOT), 'merge-base', '--is-ancestor', commit, 'refs/remotes/origin/main'],
                       check=True)
    ecr, = aws('ecr', 'describe-repositories', {'repositoryNames': [s['name']]})['repositories']
    assert ecr['repositoryUri'] == s['repository'] and ecr['imageTagMutability'] == 'IMMUTABLE'
    check_tags(aws('ecr', 'list-tags-for-resource', {'resourceArn': ecr['repositoryArn']})['tags'], 'registry')
    tag = ('smoke-' if mode == 'smoke' else '') + commit
    detail, = aws('ecr', 'describe-images', {'repositoryName': s['name'], 'imageIds': [{'imageTag': tag}]})['imageDetails']
    assert detail['imageDigest'] == image.split('@', 1)[1]
    assert config_path if mode == 'production' else not config_path, 'Production requires Identity config; smoke never attaches it'
    assert not grant_path or mode == 'production', 'Smoke never assigns founder access'
    assert not use_owned_role or mode == 'production', 'Smoke never attaches the Identity role'
    identity = read_config(d, config_path, grant_path) if config_path else {}
    execution = env('ECS_EXECUTION_ROLE_ARN')
    workload = env('ECS_TASK_ROLE_ARN') if identity else None
    variables = {'NODE_ENV': 'production', 'PORT': str(PORT), 'PUBLIC_ORIGIN': ORIGIN, 'RELEASE_SHA': commit, **identity}
    if identity:
        confirm_bindings(s)
        variables['IRON_TRUST_ALB'] = '1'
    if use_owned_role:
        workload = workload_role.ensure(d, commit, identity)
    for role in filter(None, [execution, workload]):
        assert role.startswith(f'arn:aws:iam::{s["account"]}:role/factory/{env("AWS_SCOPE")}/work/')
    log_tags = aws('logs', 'list-tags-log-group', {'logGroupName': s['logs']})['tags']
    assert s['logs'] == '/ecs/' + s['name']
    check_tags([{'Key': k, 'Value': v} for k, v in log_tags.items()], 'logs')
    task = {'family': s['name'], 'networkMode': 'awsvpc', 'requiresCompatibilities': ['FARGATE'],
            'cpu': '256', 'memory': '512', 'runtimePlatform': {'cpuArchitecture': 'X86_64', 'operatingSystemFamily': 'LINUX'},
            'executionRoleArn': execution, **({'taskRoleArn': workload} if workload else {}),
            'tags': tags('task', True) + [{'key': 'iron:commit', 'value': commit}, {'key': 'iron:mode', 'value': mode}],
            'containerDefinitions': [{'name': 'web', 'image': image, 'user': '1000:1000', 'essential': True,
                                      'workingDirectory': '/app', 'entryPoint': ['node'], 'command': ['/app/app.mjs'],
                                      'portMappings': [{'containerPort': PORT, 'protocol': 'tcp'}], 'stopTimeout': 20,
                                      'environment': [{'name': k, 'value': v} for k, v in variables.items()],
                                      'logConfiguration': {'logDriver': 'awslogs', 'options': {
                                          'awslogs-group': s['logs'], 'awslogs-region': REGION, 'awslogs-stream-prefix': 'web',
                                          'mode': 'non-blocking', 'max-buffer-size': '2m'}}}]}
    # The command and inventory only contain public runtime identifiers, never the secret value.
    arn = aws('ecs', 'register-task-definition', task, query='taskDefinition.taskDefinitionArn')
    records = s.get('releases', {}).copy()
    records[arn] = {'commit': commit, 'image': image, 'mode': mode, 'registered_at': utc_now(),
                    'admin_grant_configured': bool(grant_path), 'owned_identity_role': workload if use_owned_role else None}
    d.save('releases', records)
    print(f'task_definition={arn}')


def verify_revision(s, arn, r):
    assert arn.startswith(f'arn:aws:ecs:{REGION}:{s["account"]}:task-definition/{s["name"]}:')
    td = aws('ecs', 'describe-task-definition', {'taskDefinition': arn, 'include': ['TAGS']},
             query='{tags:tags, task:taskDefinition.{arn:taskDefinitionArn,status:status,execution:executionRoleArn,role:taskRoleArn,containers:containerDefinitions[].{image:image,command:command,entryPoint:entryPoint}}}')
    check_tags(td['tags'], 'task', lowercase=True)
    m = {t['key']: t['value'] for t in td['tags']}
    t = td['task']
    assert m['iron:commit'] == r['commit'] and m['iron:mode'] == r['mode']
    assert t['arn'] == arn and t['status'] == 'ACTIVE' and t['execution'] == env('ECS_EXECUTION_ROLE_ARN')
    expected_role = env('ECS_TASK_ROLE_ARN') if r['mode'] == 'production' else None
    if r.get('owned_identity_role'):
        definition = s['identity_workload_role']
        assert r['mode'] == 'production' and definition['arn'] == r['owned_identity_role']
        workload_role.verify(s, definition)
        expected_role = definition['arn']
    assert t['role'] == expected_role
    box, = t['containers']
    assert box == {'image': r['image'], 'command': ['/app/app.mjs'], 'entryPoint': ['node']}


def service(s):
    result = aws('ecs', 'describe-services', {'cluster': s['cluster'], 'services': [s.get('service', s['name'])], 'include': ['TAGS']})
    if not result['services']:
        assert all(f.get('reason') == 'MISSING' for f in result['failures'])
        return None
    svc, = result['services']
    assert svc['serviceName'] == s['name'] and svc['clusterArn'] == s['cluster'] and svc['status'] == 'ACTIVE'
    if 'service' in s:
        assert svc['serviceArn'] == s['service']
    check_tags(svc['tags'], 'service', lowercase=True)
    n = svc['networkConfiguration']['awsvpcConfiguration']
    assert set(n['subnets']) == {s['subnet1'], s['subnet2']} and n['securityGroups'] == [s['task_sg']] and n['assignPublicIp'] == 'ENABLED'
    assert svc['loadBalancers'] == [{'targetGroupArn': s['targets'], 'containerName': 'web', 'containerPort': PORT}]
    assert svc['launchType'] == 'FARGATE' and svc['propagateTags'] == 'SERVICE' and svc['schedulingStrategy'] == 'REPLICA'
    dc = svc['deploymentConfiguration']
    assert dc['minimumHealthyPercent'] == 0 and dc['maximumPercent'] == 100
    assert svc['desiredCount'] in (0, 1) and svc['runningCount'] <= 1 and svc['pendingCount'] <= 1
    return svc


def task_ids(s):
    return aws('ecs', 'list-tasks', {'cluster': s['cluster'], 'serviceName': s['name'], 'desiredStatus': 'RUNNING'})['taskArns']


def task_status(s, ids):
    return aws('ecs', 'describe-tasks', {'cluster': s['cluster'], 'tasks': ids},
               query='tasks[].{arn:taskArn,taskDefinitionArn:taskDefinitionArn,status:lastStatus,containers:containers[].{imageDigest:imageDigest,status:lastStatus},ip:containers[0].networkInterfaces[0].privateIpv4Address}') if ids else []


def health(s):
    return aws('elbv2', 'describe-target-health', {'TargetGroupArn': s['targets']})['TargetHealthDescriptions']


def polling(seconds, why, check):
    stop = time.monotonic() + seconds
    while True:
        result = check()
        if result:
            return result
        if time.monotonic() > stop:
            raise RuntimeError(f'Timed out: {why}. Inspect named service events, target state and /ecs log group; do not publish DNS.')
        time.sleep(3)


def update(s, **params):
    return aws('ecs', 'update-service', {'cluster': s['cluster'], 'service': s['service'], **params},
               query='service.{task:taskDefinition,desired:desiredCount}')


def wait_live(s, arn, r):
    def live():
        svc = service(s)
        if svc and svc['deployments'][0].get('rolloutState') == 'FAILED':
            raise RuntimeError('ECS deployment marked FAILED. Do not publish; inspect task startup and role access.')
        if not svc or svc['taskDefinition'] != arn or svc['desiredCount'] != 1 or svc['runningCount'] != 1 or svc['pendingCount'] != 0:
            return None
        if len(svc['deployments']) != 1 or svc['deployments'][0].get('rolloutState') != 'COMPLETED':
            return None
        with ThreadPoolExecutor(max_workers=2) as pool:
            task_read = pool.submit(lambda: task_status(s, task_ids(s)))
            targets = health(s)
            tasks = task_read.result()
        if len(tasks) != 1 or len(targets) != 1:
            return None
        task, target = tasks[0], targets[0]
        assert task['taskDefinitionArn'] == arn and task['status'] == 'RUNNING'
        assert task['containers'][0]['imageDigest'] == r['image'].split('@', 1)[1], 'Unexpected active image digest'
        assert target['Target']['Id'] == task['ip'] and target['Target']['Port'] == PORT, 'Unexpected active target'
        return task if target['TargetHealth']['State'] == 'healthy' else None
    return polling(360, 'one healthy task with pinned image', live)


def switch(d, arn):
    s = d.state
    r = release_record(d, arn)
    verify_revision(s, arn, r)
    confirm_bindings(s)
    rows = dns_rows()
    if r['mode'] == 'smoke':
        assert not rows, 'Smoke may never replace an exposed service'
    elif rows:
        verified_dns(d, rows)
    svc = service(s)
    if not svc:
        assert 'service' not in s, 'Recorded service missing; reconcile before recreating'
        assert not health(s), 'Target group unexpectedly has pre-registered targets'
        service_arn = aws('ecs', 'create-service', {'cluster': s['cluster'], 'serviceName': s['name'],
            'taskDefinition': arn, 'launchType': 'FARGATE', 'platformVersion': 'LATEST', 'desiredCount': 1,
            'healthCheckGracePeriodSeconds': 30, 'tags': tags('service', True), 'propagateTags': 'SERVICE',
            'deploymentConfiguration': {'minimumHealthyPercent': 0, 'maximumPercent': 100,
                'deploymentCircuitBreaker': {'enable': True, 'rollback': False}},
            'networkConfiguration': {'awsvpcConfiguration': {'subnets': [s['subnet1'], s['subnet2']],
                'securityGroups': [s['task_sg']], 'assignPublicIp': 'ENABLED'}},
            'loadBalancers': [{'targetGroupArn': s['targets'], 'containerName': 'web', 'containerPort': PORT}]},
            query='service.serviceArn')
        d.save('service', service_arn)
    else:
        assert 'service' in s, 'Service exists without inventory entry; reconcile before writing'
        if svc['taskDefinition'] != arn or svc['desiredCount'] != 1:
            release_record(d, svc['taskDefinition'])
            previous = s.get('active')
            d.save('attempt', {'from': previous, 'to': arn, 'at': utc_now()})
            # Guarantee one authority: fully stop old tasks before starting any new task.
            drain(s, svc)
            update(s, desiredCount=1, taskDefinition=arn)
    task = wait_live(s, arn, r)
    print(f'one_healthy_task={task["arn"]} image={r["image"]}', flush=True)
    probe(r['commit'], via=s['alb_dns'], smoke=r['mode'] == 'smoke')
    if rows:
        probe(r['commit'])
    d.save('active', arn)
    history = s.get('history', []).copy()
    history.append({'at': utc_now(), 'task_definition': arn, 'task': task['arn'], 'public_at_test': bool(rows)})
    d.save('history', history)


def drain(s, svc):
    ids = task_ids(s)
    if svc['desiredCount']:
        update(s, desiredCount=0)
    def drained():
        state = service(s)
        if not state or state['desiredCount'] or state['runningCount'] or state['pendingCount']:
            return False
        with ThreadPoolExecutor(max_workers=3) as pool:
            running = pool.submit(task_ids, s)
            old = pool.submit(task_status, s, ids)
            targets = pool.submit(health, s)
        return (not running.result() and not targets.result()
                and {t['arn'] for t in old.result() if t['status'] == 'STOPPED'} == set(ids))
    polling(240, 'old tasks STOPPED and target group empty', drained)


def quiesce(d):
    s = d.state
    confirm_bindings(s)
    rows = dns_rows()
    if rows:
        verified_dns(d, rows)
    assert s.get('service')
    svc = service(s)
    assert svc, 'Recorded service is missing'
    release_record(d, svc['taskDefinition'])
    drain(s, svc)
    d.save('paused_at', utc_now())


def dns_rows():
    protected = json.loads(os.environ.get('PEROTTINO_PROJECT_DNS_PROTECTED_RECORDS', '[]'))
    assert HOST == 'game.' + env('DOMAIN') and HOST not in {name.lower().rstrip('.') for name in protected}
    rows = aws('route53', 'list-resource-record-sets', {'HostedZoneId': env('ZONE_ID')})['ResourceRecordSets']
    assert not any(row['Name'].lower() in ('*.' + env('DOMAIN') + '.', '\\052.' + env('DOMAIN') + '.') for row in rows), 'Wildcard exists; reconcile DNS ownership'
    return [row for row in rows if row['Name'].lower().rstrip('.') == HOST]


def cname(s):
    return {'Name': HOST + '.', 'Type': 'CNAME', 'TTL': 60, 'ResourceRecords': [{'Value': s['alb_dns'].lower().rstrip('.') + '.'}]}


def verified_dns(d, rows):
    assert rows == [cname(d.state)] and d.state.get('dns', {}).get('zone') == env('ZONE_ID'), 'Exact DNS record exists without corresponding ownership inventory; stop'


def publish(d, arn):
    s = d.state
    r = release_record(d, arn)
    assert r['mode'] == 'production' and s['active'] == arn, 'Only the currently preflight-verified real game may be published'
    verify_revision(s, arn, r)
    confirm_bindings(s)
    wait_live(s, arn, r)
    probe(r['commit'], via=s['alb_dns'])
    rows = dns_rows()
    if rows:
        verified_dns(d, rows)
    else:
        zone = env('ZONE_ID')
        record = cname(s)
        info = aws('route53', 'change-resource-record-sets', {'HostedZoneId': zone,
            'ChangeBatch': {'Comment': 'Iron Meridian public TLS and WebSocket endpoint',
            'Changes': [{'Action': 'CREATE', 'ResourceRecordSet': record}]}})['ChangeInfo']
        d.save('dns', {'zone': zone, 'record': record, 'change': info['Id'], 'started_at': utc_now()})
        polling(180, 'Route 53 change INSYNC', lambda: aws('route53', 'get-change', {'Id': info['Id']})['ChangeInfo']['Status'] == 'INSYNC')
    def resolves():
        try:
            return socket.getaddrinfo(HOST, 443, family=socket.AF_INET, type=socket.SOCK_STREAM)
        except socket.gaierror:
            return None
    polling(180, 'public hostname resolves', resolves)
    probe(r['commit'])
    d.save('last_public_verification', {'at': utc_now(), 'commit': r['commit'], 'task_definition': arn})


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('inventory')
    sub = p.add_subparsers(dest='command', required=True)
    reg = sub.add_parser('register')
    reg.add_argument('commit')
    reg.add_argument('image')
    reg.add_argument('--mode', choices=['smoke', 'production'], required=True)
    reg.add_argument('--config')
    reg.add_argument('--verified-admin-grant', help='Optional private manifest after Identity verifies the founder account')
    reg.add_argument('--use-owned-identity-role', action='store_true',
                     help='Provision/use the inventoried tagged application task role instead of the supplied ECS task role')
    for cmd in ['deploy', 'publish']:
        action = sub.add_parser(cmd)
        action.add_argument('task_definition')
    sub.add_parser('quiesce', help='Stop service tasks, leave exact owned DNS intact')
    args = p.parse_args()
    with operation_lock(args.inventory) as inventory:
        d = Deployment(inventory)
        if args.command == 'register':
            register(d, args.commit, args.image, args.mode, args.config, args.verified_admin_grant, args.use_owned_identity_role)
        elif args.command == 'deploy':
            switch(d, args.task_definition)
        elif args.command == 'publish':
            publish(d, args.task_definition)
        elif args.command == 'quiesce':
            quiesce(d)


if __name__ == '__main__':
    main()
