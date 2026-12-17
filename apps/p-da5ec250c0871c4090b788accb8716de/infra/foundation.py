#!/usr/bin/env python3
"""Create the isolated Flux Ridge foundation or verify the recorded resources.

No DNS, customer data stores, task definitions or service changes here.
One operator at a time. On uncertain creation, reconcile against AWS first.
"""
import json
import os
from pathlib import Path
import subprocess
import sys

PRODUCT = 'p-da5ec250c0871c4090b788accb8716de'
ORIGIN = 'https://game.apps.co.carloperottino.com'
HOST = ORIGIN.removeprefix('https://')
SUFFIX = 'flux-ridge'
REGION = os.environ['AWS_REGION']
NAME = os.environ['PEROTTINO_PROJECT_AWS_PREFIX'] + SUFFIX
BALANCER = os.environ['PEROTTINO_PROJECT_BALANCER_PREFIX'] + SUFFIX
BASE = json.loads(os.environ['PEROTTINO_PROJECT_AWS_TAGS'])
CERT = os.environ['PEROTTINO_PROJECT_CERTIFICATE_ARN']
LOG_GROUP = '/ecs/' + NAME


class AwsError(RuntimeError):
    pass


def aws(service, operation, *args, **fields):
    args = [*args, *(('--cli-input-json', json.dumps(fields)) if fields else ())]
    cmd = ['aws', service, operation, *args, '--region', REGION, '--output', 'json']
    p = subprocess.run(cmd, capture_output=True, text=True, check=False)
    if p.returncode:
        raise AwsError(f'{service}:{operation}: {p.stderr.strip()}')
    return json.loads(p.stdout) if p.stdout.strip() else {}


def save(path, record):
    tmp = path.with_suffix('.tmp')
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, 'w') as f:
        json.dump(record, f, indent=2)
        f.write('\n')
    tmp.replace(path)


def git(*args):
    return subprocess.check_output(['git', '-C', str(Path(__file__).resolve().parent), *args], text=True).strip()


def provenance(sha, branch='main'):
    return {**BASE, 'perottino:product-id': PRODUCT, 'perottino:workload': SUFFIX,
            'factory:commit': sha, 'factory:branch': branch,
            'factory:author': git('show', '-s', '--format=%an', sha)}


def aws_tags(tags, lower=False):
    return [{('key' if lower else 'Key'): k, ('value' if lower else 'Value'): v}
            for k, v in tags.items()]


def check_tag_map(tags, expected_name=None):
    expected = {**BASE, 'perottino:product-id': PRODUCT, 'perottino:workload': SUFFIX}
    if expected_name:
        expected['Name'] = expected_name
    if any(tags.get(k) != v for k, v in expected.items()):
        raise RuntimeError('Ownership tag mismatch; no mutation allowed')


def upper_map(tags):
    return {t['Key']: t['Value'] for t in tags}


def lower_map(tags):
    return {t['key']: t['value'] for t in tags}


def require_context():
    if REGION != 'us-east-1' or 'game.' + os.environ['PEROTTINO_PROJECT_DOMAIN'] != HOST:
        raise RuntimeError('This foundation must use the verified Flux Ridge origin and us-east-1')
    products = json.loads(os.environ.get('PEROTTINO_PROJECT_PRODUCTS', '[]'))
    if products and not any(p.get('id') == PRODUCT and p.get('origin') == ORIGIN for p in products):
        raise RuntimeError('Products output does not match the verified handoff')
    contract = (Path(__file__).resolve().parents[1] / 'CONTRACT.md').read_text()
    if PRODUCT not in contract or ' ' + ORIGIN + '.' not in contract:
        raise RuntimeError('Checkout contract does not match the verified project handoff')


def foundation(path, sha, verify=False):
    require_context()
    account = aws('sts', 'get-caller-identity')['Account']
    record = json.loads(path.read_text()) if path.exists() else {}
    crosscheck = {'account': account, 'region': REGION, 'product': PRODUCT, 'origin': ORIGIN,
                  'name': NAME, 'balancerName': BALANCER, 'certificateArn': CERT}
    if any(k in record and record[k] != v for k, v in crosscheck.items()):
        raise RuntimeError('Deployment record belongs to a different target')
    record.update(crosscheck)
    record.setdefault('foundationCommit', sha)
    tags = provenance(record['foundationCommit'])

    def tagged(resource_type, name):
        return [{'ResourceType': resource_type, 'Tags': aws_tags({**tags, 'Name': name})}]

    def assign(key, val):
        record[key] = val
        save(path, record)
        print(f'{key}: {val}', flush=True)
        return val

    def ensure(key, create):
        if key in record:
            return record[key]
        if verify:
            raise RuntimeError(f'Missing {key} in deployment record')
        return assign(key, create())

    def ec2_one(op, array, id_field, flag, rid, expected_name, **matching):
        items = aws('ec2', op, flag, rid)[array]
        if len(items) != 1 or items[0][id_field] != rid:
            raise RuntimeError(f'Cannot verify {rid} ({expected_name})')
        item = items[0]
        check_tag_map(upper_map(item.get('Tags', [])), expected_name)
        if any(item.get(k) != v for k, v in matching.items()):
            raise RuntimeError(f'Placement mismatch for {rid}')
        return item

    def elb_owned(arn):
        t = aws('elbv2', 'describe-tags', '--resource-arns', arn)['TagDescriptions']
        if len(t) != 1 or t[0]['ResourceArn'] != arn:
            raise RuntimeError(f'Cannot verify tags on {arn}')
        check_tag_map(upper_map(t[0]['Tags']))

    cert = aws('acm', 'describe-certificate', CertificateArn=CERT)['Certificate']
    if cert['Status'] != 'ISSUED' or '*.' + os.environ['PEROTTINO_PROJECT_DOMAIN'] not in cert['SubjectAlternativeNames']:
        raise RuntimeError('Configured shared ACM certificate does not cover the exact hostname')

    repo = ensure('repositoryArn', lambda: aws('ecr', 'create-repository', repositoryName=NAME,
                imageTagMutability='IMMUTABLE', imageScanningConfiguration={'scanOnPush': True},
                tags=aws_tags(tags))['repository']['repositoryArn'])
    expected_repo = f'arn:aws:ecr:{REGION}:{account}:repository/{NAME}'
    if repo != expected_repo:
        raise RuntimeError('Unexpected repository ARN')
    check_tag_map(upper_map(aws('ecr', 'list-tags-for-resource', resourceArn=repo)['tags']))
    repo_config = aws('ecr', 'describe-repositories', repositoryNames=[NAME])['repositories'][0]
    if repo_config['imageTagMutability'] != 'IMMUTABLE' or repo_config['repositoryArn'] != repo:
        raise RuntimeError('Repository config mismatch')

    cluster = ensure('clusterArn', lambda: aws('ecs', 'create-cluster', clusterName=NAME,
                     tags=aws_tags(tags, lower=True))['cluster']['clusterArn'])
    clusters = aws('ecs', 'describe-clusters', clusters=[NAME], include=['TAGS'])['clusters']
    if len(clusters) != 1 or clusters[0]['clusterArn'] != cluster or clusters[0]['status'] != 'ACTIVE':
        raise RuntimeError('Cluster config mismatch')
    check_tag_map(lower_map(clusters[0]['tags']))

    def create_logs():
        aws('logs', 'create-log-group', logGroupName=LOG_GROUP, tags=tags)
        return LOG_GROUP

    log_group = ensure('logGroup', create_logs)
    if log_group != LOG_GROUP:
        raise RuntimeError('Unexpected log group')
    check_tag_map(aws('logs', 'list-tags-log-group', logGroupName=LOG_GROUP)['tags'])
    groups = aws('logs', 'describe-log-groups', logGroupNamePrefix=LOG_GROUP)['logGroups']
    exact_log = next(g for g in groups if g['logGroupName'] == LOG_GROUP)
    if exact_log.get('retentionInDays') != 7:
        if verify:
            raise RuntimeError('Log retention drifted')
        aws('logs', 'put-retention-policy', logGroupName=LOG_GROUP, retentionInDays=7)

    def create_vpc():
        named = aws('ec2', 'describe-vpcs', Filters=[{'Name': 'tag:Name', 'Values': [NAME]}])['Vpcs']
        if named:
            raise RuntimeError('Named VPC exists outside the deployment record; will not adopt')
        return aws('ec2', 'create-vpc', CidrBlock='10.231.0.0/16', InstanceTenancy='default',
                   TagSpecifications=tagged('vpc', NAME))['Vpc']['VpcId']

    vpc = ensure('vpcId', create_vpc)
    ec2_one('describe-vpcs', 'Vpcs', 'VpcId', '--vpc-ids', vpc, NAME, CidrBlock='10.231.0.0/16', IsDefault=False)
    dns = aws('ec2', 'describe-vpc-attribute', '--vpc-id', vpc, '--attribute', 'enableDnsSupport')
    if not dns['EnableDnsSupport']['Value']:
        raise RuntimeError('VPC DNS support is required')
    gateway = ensure('gatewayId', lambda: aws('ec2', 'create-internet-gateway',
                     TagSpecifications=tagged('internet-gateway', NAME))['InternetGateway']['InternetGatewayId'])
    igw = ec2_one('describe-internet-gateways', 'InternetGateways', 'InternetGatewayId', '--internet-gateway-ids', gateway, NAME)
    if igw['Attachments'] != [{'State': 'available', 'VpcId': vpc}]:
        if verify or igw['Attachments']:
            raise RuntimeError('Internet gateway attachment mismatch')
        aws('ec2', 'attach-internet-gateway', InternetGatewayId=gateway, VpcId=vpc)
    rt = ensure('routeTableId', lambda: aws('ec2', 'create-route-table', VpcId=vpc,
                TagSpecifications=tagged('route-table', NAME))['RouteTable']['RouteTableId'])
    routes = ec2_one('describe-route-tables', 'RouteTables', 'RouteTableId', '--route-table-ids', rt, NAME, VpcId=vpc)
    default = next((r for r in routes['Routes'] if r.get('DestinationCidrBlock') == '0.0.0.0/0'), None)
    if default is None and not verify:
        aws('ec2', 'create-route', RouteTableId=rt, DestinationCidrBlock='0.0.0.0/0', GatewayId=gateway)
    elif (default or {}).get('GatewayId') != gateway or (default or {}).get('State') != 'active':
        raise RuntimeError('Default route not active on the recorded internet gateway')
    subnets = []
    for letter, i in [('a', 1), ('b', 2)]:
        az = REGION + letter
        cidr = f'10.231.{i}.0/24'
        name = NAME + '-' + letter
        subnet = ensure('subnet' + letter.upper(), lambda: aws('ec2', 'create-subnet', CidrBlock=cidr,
                        AvailabilityZone=az, VpcId=vpc, TagSpecifications=tagged('subnet', name))['Subnet']['SubnetId'])
        ec2_one('describe-subnets', 'Subnets', 'SubnetId', '--subnet-ids', subnet, name,
                AvailabilityZone=az, VpcId=vpc, CidrBlock=cidr)
        subnets.append(subnet)
        associations = aws('ec2', 'describe-route-tables', Filters=[{'Name': 'association.subnet-id', 'Values': [subnet]}])['RouteTables']
        if not associations and not verify:
            aws('ec2', 'associate-route-table', RouteTableId=rt, SubnetId=subnet)
        elif {r['RouteTableId'] for r in associations} != {rt}:
            raise RuntimeError('Subnet is not associated to the recorded route table')

    def group(kind):
        name = NAME + '-' + kind
        gid = ensure(kind + 'Sg', lambda: aws('ec2', 'create-security-group', GroupName=name,
                     Description=f'Flux Ridge {kind}', VpcId=vpc, TagSpecifications=tagged('security-group', name))['GroupId'])
        ec2_one('describe-security-groups', 'SecurityGroups', 'GroupId', '--group-ids', gid, name,
                VpcId=vpc, GroupName=name)
        return gid

    lb_sg, task_sg = group('alb'), group('task')

    def restrict(gid, kind, rules):
        def list_rules():
            return aws('ec2', 'describe-security-group-rules', Filters=[{'Name': 'group-id', 'Values': [gid]}])['SecurityGroupRules']

        def shape(r):
            return (r['IsEgress'], r['IpProtocol'], r.get('FromPort'), r.get('ToPort'),
                    r.get('CidrIpv4') or r.get('ReferencedGroupInfo', {}).get('GroupId'))

        for egress, port, peer in rules:
            direction = 'egress' if egress else 'ingress'
            expected = (egress, 'tcp', port, port, peer)
            name = f'{NAME}-{kind}-{direction}-{port}'
            actual = [r for r in list_rules() if shape(r) == expected]
            if not actual and not verify:
                allowed = {'IpRanges': [{'CidrIp': peer}]} if '/' in peer else {'UserIdGroupPairs': [{'GroupId': peer}]}
                p = {'IpProtocol': 'tcp', 'FromPort': port, 'ToPort': port, **allowed}
                aws('ec2', 'authorize-security-group-' + direction, GroupId=gid, IpPermissions=[p],
                    TagSpecifications=tagged('security-group-rule', name))
            elif len(actual) == 1:
                check_tag_map(upper_map(actual[0].get('Tags', [])), name)
            else:
                raise RuntimeError('Missing/ambiguous tagged rule')
        expected_shapes = {(e, 'tcp', p, p, peer) for e, p, peer in rules}
        for r in list_rules():
            if shape(r) in expected_shapes:
                continue
            if not verify and shape(r) in {(True, '-1', None, None, '0.0.0.0/0'), (True, '-1', -1, -1, '0.0.0.0/0')} and not r.get('Tags'):
                # Default egress was generated implicitly by EC2 when this owned SG was made.
                aws('ec2', 'revoke-security-group-egress', GroupId=gid, SecurityGroupRuleIds=[r['SecurityGroupRuleId']])
                continue
            raise RuntimeError('Unexpected rule in recorded security group')

    restrict(lb_sg, 'alb', [(False, 443, '0.0.0.0/0'), (True, 8080, task_sg)])
    restrict(task_sg, 'task', [(False, 8080, lb_sg), (True, 443, '0.0.0.0/0')])

    lb = ensure('albArn', lambda: aws('elbv2', 'create-load-balancer', Name=BALANCER,
                Scheme='internet-facing', Type='application', IpAddressType='ipv4', Subnets=subnets,
                SecurityGroups=[lb_sg], Tags=aws_tags(tags))['LoadBalancers'][0]['LoadBalancerArn'])
    elb_owned(lb)
    lb_actual = aws('elbv2', 'describe-load-balancers', LoadBalancerArns=[lb])['LoadBalancers'][0]
    if (lb_actual['LoadBalancerName'] != BALANCER or lb_actual['VpcId'] != vpc or lb_actual['Type'] != 'application'
        or lb_actual['Scheme'] != 'internet-facing' or lb_actual['IpAddressType'] != 'ipv4'
        or {z['SubnetId'] for z in lb_actual['AvailabilityZones']} != set(subnets) or lb_actual['SecurityGroups'] != [lb_sg]):
        raise RuntimeError('ALB placement/config mismatch')
    if 'albDns' not in record:
        assign('albDns', lb_actual['DNSName'])
    elif record['albDns'] != lb_actual['DNSName']:
        raise RuntimeError('Recorded ALB DNS differs')
    if not verify:
        aws('elbv2', 'modify-load-balancer-attributes', LoadBalancerArn=lb, Attributes=[
            {'Key': 'idle_timeout.timeout_seconds', 'Value': '75'},
            {'Key': 'routing.http.drop_invalid_header_fields.enabled', 'Value': 'true'}])
    tg = ensure('targetGroupArn', lambda: aws('elbv2', 'create-target-group', Name=BALANCER, Protocol='HTTP',
                ProtocolVersion='HTTP1', Port=8080, VpcId=vpc, TargetType='ip', HealthCheckProtocol='HTTP',
                HealthCheckPath='/healthz', HealthCheckIntervalSeconds=10, HealthCheckTimeoutSeconds=3,
                HealthyThresholdCount=2, UnhealthyThresholdCount=2, Matcher={'HttpCode': '200'},
                Tags=aws_tags(tags))['TargetGroups'][0]['TargetGroupArn'])
    elb_owned(tg)
    tg_actual = aws('elbv2', 'describe-target-groups', TargetGroupArns=[tg])['TargetGroups'][0]
    if (tg_actual['TargetGroupName'] != BALANCER or tg_actual['VpcId'] != vpc or tg_actual['Protocol'] != 'HTTP'
        or tg_actual['TargetType'] != 'ip' or tg_actual['Port'] != 8080 or tg_actual['HealthCheckPath'] != '/healthz'
        or set(tg_actual['LoadBalancerArns']) - {lb}):
        raise RuntimeError('Target group placement/config mismatch')
    if not verify:
        aws('elbv2', 'modify-target-group-attributes', TargetGroupArn=tg,
            Attributes=[{'Key': 'deregistration_delay.timeout_seconds', 'Value': '10'}])
    listener = ensure('listenerArn', lambda: aws('elbv2', 'create-listener', LoadBalancerArn=lb,
                      Protocol='HTTPS', Port=443, SslPolicy='ELBSecurityPolicy-TLS13-1-2-2021-06',
                      Certificates=[{'CertificateArn': CERT}],
                      DefaultActions=[{'Type': 'forward', 'TargetGroupArn': tg}], Tags=aws_tags(tags))['Listeners'][0]['ListenerArn'])
    elb_owned(listener)
    listeners = aws('elbv2', 'describe-listeners', LoadBalancerArn=lb)['Listeners']
    if len(listeners) != 1:
        raise RuntimeError('Unexpected listener count')
    actual = listeners[0]
    if (actual['ListenerArn'] != listener or actual['Protocol'] != 'HTTPS' or actual['Port'] != 443
        or actual['Certificates'][0]['CertificateArn'] != CERT or actual['DefaultActions'][0].get('TargetGroupArn') != tg):
        raise RuntimeError('HTTPS listener placement/config mismatch')
    if verify and lb_actual['State']['Code'] != 'active':
        raise RuntimeError('ALB is not active')
    print('Flux Ridge foundation verified (does not verify the ECS service).', flush=True)
    return record


if __name__ == '__main__':
    if len(sys.argv) != 4 or sys.argv[1] not in ('apply', 'verify'):
        sys.exit('Usage: foundation.py apply|verify PRIVATE_RECORD.json FOUNDATION_MAIN_SHA')
    try:
        foundation(Path(sys.argv[2]), sys.argv[3], verify=sys.argv[1] == 'verify')
    except (AwsError, RuntimeError) as e:
        sys.exit(str(e))
