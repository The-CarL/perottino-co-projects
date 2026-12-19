#!/usr/bin/env python3
"""Provision and record Iron Meridian's isolated ECS/ALB dependencies, using the task role."""
import concurrent.futures
from contextlib import contextmanager, nullcontext
import fcntl
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import threading

HOST = 'game.apps.co.carloperottino.com'
ORIGIN = f'https://{HOST}'
APP = 'iron-meridian'
REGION = 'us-east-1'
VPC_CIDR = '10.80.0.0/16'
SUBNETS = ('10.80.0.0/24', '10.80.1.0/24')
PORT = 8080
ALB_ATTRIBUTES = {
    'idle_timeout.timeout_seconds': '180',
    'routing.http.drop_invalid_header_fields.enabled': 'true',
    'routing.http.xff_header_processing.mode': 'append',
    'routing.http.xff_client_port.enabled': 'false',
}


def aws(service, action, params=None, *, query=None):
    cmd = ['aws', '--region', REGION, '--no-cli-pager', '--no-cli-auto-prompt',
           '--cli-connect-timeout', '10', '--cli-read-timeout', '20', '--output', 'json', service, action]
    if query is not None:
        cmd += ['--query', query]
    # Older AWS CLI builds load file inputs multiple times; /dev/stdin is
    # not rewindable. A private, removed-on-close file also avoids argv data.
    with (tempfile.NamedTemporaryFile(mode='w', encoding='utf-8') if params is not None else nullcontext()) as payload:
        if payload is not None:
            json.dump(params, payload)
            payload.flush()
            cmd += ['--cli-input-json', 'file://' + payload.name]
        result = subprocess.run(cmd, stdin=subprocess.DEVNULL, text=True, capture_output=True, timeout=70)
    if result.returncode != 0:
        raise RuntimeError(f'{service}:{action}: {result.stderr.strip()}')
    return json.loads(result.stdout) if result.stdout.strip() else None


def env(key):
    return os.environ['PEROTTINO_PROJECT_' + key]


def owner_tags():
    tags = json.loads(env('AWS_TAGS'))
    assert isinstance(tags, dict) and tags.get('factory:s'), 'Ownership tag map required'
    return {**tags, 'perottino:application': APP}


def tags(kind, lowercase=False):
    d = {**owner_tags(), 'iron:component': kind}
    key, value = ('key', 'value') if lowercase else ('Key', 'Value')
    return [{key: k, value: v} for k, v in sorted(d.items())]


def check_tags(actual, kind, *, lowercase=False):
    k, v = ('key', 'value') if lowercase else ('Key', 'Value')
    got = {t[k]: t[v] for t in (actual or [])}
    assert all(got.get(t[k]) == t[v] for t in tags(kind, lowercase)), f'Ownership mismatch for {kind}'


def spec(rtype, kind):
    return [{'ResourceType': rtype, 'Tags': tags(kind)}]


@contextmanager
def operation_lock(path):
    if not __debug__:
        raise SystemExit('Ownership checks require standard Python (no -O/PYTHONOPTIMIZE)')
    path = Path(path).resolve()
    path.parent.mkdir(parents=True, exist_ok=True)
    fd = os.open(str(path) + '.lock', os.O_CREAT | os.O_RDWR, 0o600)
    with os.fdopen(fd, 'w') as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise SystemExit('Another operation is using this inventory; inspect before retrying') from None
        yield path


class Deployment:
    def __init__(self, path):
        self.path = Path(path)
        self.lock = threading.Lock()
        assert os.environ.get('AWS_REGION', REGION) == REGION, f'Expected {REGION}'
        assert env('DOMAIN') == HOST.split('.', 1)[1], 'Unexpected application zone'
        account = aws('sts', 'get-caller-identity')['Account']
        self.name = env('AWS_PREFIX') + 'iron-v1'
        self.lb_name = env('BALANCER_PREFIX') + 'iron-v1'
        self.cert = env('CERTIFICATE_ARN')
        assert self.cert.startswith(f'arn:aws:acm:{REGION}:{account}:certificate/'), 'Unexpected TLS certificate region/account'
        identity = {'account': account, 'region': REGION, 'name': self.name, 'lb_name': self.lb_name, 'host': HOST, 'app': APP}
        self.state = json.loads(self.path.read_text()) if self.path.exists() else identity.copy()
        for k, v in identity.items():
            assert self.state.get(k) == v, f'Inventory mismatch: {k}'

    def save(self, key, value):
        with self.lock:
            self.state[key] = value
            self.path.parent.mkdir(parents=True, exist_ok=True)
            tmp = self.path.with_suffix('.tmp')
            tmp.write_text(json.dumps(self.state, indent=2, sort_keys=True) + '\n')
            tmp.replace(self.path)
            print(f'{key}={value}', flush=True)
        return value

    def ensure(self, key, create, verify):
        if key not in self.state:
            self.save(key, create())
        val = self.state[key]
        verify(val)
        return val

    def ec2(self, key, create, args, obj, field, describe, id_key, plural, kind, match=None):
        def verify(val):
            actual, = aws('ec2', describe, {id_key: [val]})[plural]
            check_tags(actual['Tags'], kind)
            if match:
                assert all(actual.get(k) == v for k, v in match.items()), f'{kind}: dependencies/config mismatch'
        return self.ensure(key, lambda: aws('ec2', create, args)[obj][field] if obj else aws('ec2', create, args)[field], verify)

    def shared(self):
        def make_registry():
            result = aws('ecr', 'create-repository', {'repositoryName': self.name, 'imageTagMutability': 'IMMUTABLE',
                         'imageScanningConfiguration': {'scanOnPush': True}, 'tags': tags('registry')})['repository']
            return result['repositoryUri']
        def verify_registry(uri):
            repo, = aws('ecr', 'describe-repositories', {'repositoryNames': [self.name]})['repositories']
            assert repo['repositoryUri'] == uri and repo['imageTagMutability'] == 'IMMUTABLE'
            check_tags(aws('ecr', 'list-tags-for-resource', {'resourceArn': repo['repositoryArn']})['tags'], 'registry')
        self.ensure('repository', make_registry, verify_registry)

        def verify_cluster(arn):
            cluster, = aws('ecs', 'describe-clusters', {'clusters': [arn], 'include': ['TAGS']})['clusters']
            assert cluster['clusterArn'] == arn and cluster['clusterName'] == self.name and cluster['status'] == 'ACTIVE'
            check_tags(cluster['tags'], 'cluster', lowercase=True)
        self.ensure('cluster', lambda: aws('ecs', 'create-cluster', {'clusterName': self.name, 'tags': tags('cluster', True)})['cluster']['clusterArn'], verify_cluster)

        log_name = '/ecs/' + self.name
        def make_log():
            aws('logs', 'create-log-group', {'logGroupName': log_name, 'tags': {t['Key']: t['Value'] for t in tags('logs')}})
            return log_name
        def verify_log(name):
            assert name == log_name
            check_tags([{'Key': k, 'Value': v} for k, v in aws('logs', 'list-tags-log-group', {'logGroupName': name})['tags'].items()], 'logs')
        l = self.ensure('logs', make_log, verify_log)
        groups = aws('logs', 'describe-log-groups', {'logGroupNamePrefix': l})['logGroups']
        group, = [g for g in groups if g['logGroupName'] == l]
        if group.get('retentionInDays') != 14:
            aws('logs', 'put-retention-policy', {'logGroupName': l, 'retentionInDays': 14})

    def network(self):
        cert = aws('acm', 'describe-certificate', {'CertificateArn': self.cert})['Certificate']
        assert cert['Status'] == 'ISSUED' and '*.' + env('DOMAIN') in cert['SubjectAlternativeNames'], 'Certificate not usable'
        if 'vpc' not in self.state:
            assert not aws('ec2', 'describe-vpcs', {'Filters': [{'Name': 'tag:perottino:application', 'Values': [APP]}]})['Vpcs'], 'Existing app VPC; reconcile inventory before creating a duplicate'
        vpc = self.ec2('vpc', 'create-vpc', {'CidrBlock': VPC_CIDR, 'TagSpecifications': spec('vpc', 'vpc')},
                       'Vpc', 'VpcId', 'describe-vpcs', 'VpcIds', 'Vpcs', 'vpc', {'CidrBlock': VPC_CIDR})
        igw = self.ec2('igw', 'create-internet-gateway', {'TagSpecifications': spec('internet-gateway', 'igw')},
                       'InternetGateway', 'InternetGatewayId', 'describe-internet-gateways', 'InternetGatewayIds', 'InternetGateways', 'igw')
        ig, = aws('ec2', 'describe-internet-gateways', {'InternetGatewayIds': [igw]})['InternetGateways']
        if not ig['Attachments']:
            aws('ec2', 'attach-internet-gateway', {'InternetGatewayId': igw, 'VpcId': vpc})
        else:
            assert {a['VpcId'] for a in ig['Attachments']} == {vpc}, 'IGW attachment mismatch'
        rt = self.ec2('routes', 'create-route-table', {'VpcId': vpc, 'TagSpecifications': spec('route-table', 'routes')},
                      'RouteTable', 'RouteTableId', 'describe-route-tables', 'RouteTableIds', 'RouteTables', 'routes', {'VpcId': vpc})
        route_table, = aws('ec2', 'describe-route-tables', {'RouteTableIds': [rt]})['RouteTables']
        default_routes = [r for r in route_table['Routes'] if r.get('DestinationCidrBlock') == '0.0.0.0/0']
        if not default_routes:
            aws('ec2', 'create-route', {'RouteTableId': rt, 'DestinationCidrBlock': '0.0.0.0/0', 'GatewayId': igw})
        else:
            assert len(default_routes) == 1 and default_routes[0]['GatewayId'] == igw and default_routes[0]['State'] == 'active'
        zones = aws('ec2', 'describe-availability-zones', {'Filters': [{'Name': 'state', 'Values': ['available']}, {'Name': 'zone-type', 'Values': ['availability-zone']}]})['AvailabilityZones']
        chosen = sorted(z['ZoneName'] for z in zones)[:2]
        assert len(chosen) == 2
        subs = []
        for i, (cidr, zone) in enumerate(zip(SUBNETS, chosen)):
            kind = f'subnet{i + 1}'
            subnet = self.ec2(kind, 'create-subnet', {'VpcId': vpc, 'CidrBlock': cidr, 'AvailabilityZone': zone, 'TagSpecifications': spec('subnet', kind)},
                              'Subnet', 'SubnetId', 'describe-subnets', 'SubnetIds', 'Subnets', kind, {'VpcId': vpc, 'CidrBlock': cidr, 'AvailabilityZone': zone})
            subs.append(subnet)
            assoc = aws('ec2', 'describe-route-tables', {'Filters': [{'Name': 'association.subnet-id', 'Values': [subnet]}]})['RouteTables']
            if not assoc:
                result = aws('ec2', 'associate-route-table', {'RouteTableId': rt, 'SubnetId': subnet})
                self.save(f'{kind}_route_assoc', result['AssociationId'])
            else:
                assert {r['RouteTableId'] for r in assoc} == {rt}, 'Subnet route table mismatch'
        def group(kind):
            return self.ec2(kind, 'create-security-group', {'GroupName': self.name + '-' + kind, 'Description': 'Iron Meridian ' + kind,
                            'VpcId': vpc, 'TagSpecifications': spec('security-group', kind)}, None, 'GroupId',
                            'describe-security-groups', 'GroupIds', 'SecurityGroups', kind, {'VpcId': vpc})
        alb_sg, task_sg = group('alb_sg'), group('task_sg')
        self.ingress(alb_sg, 'alb_ingress', 443, {'IpRanges': [{'CidrIp': '0.0.0.0/0', 'Description': 'Public TLS'}]})
        self.ingress(task_sg, 'task_ingress', PORT, {'UserIdGroupPairs': [{'GroupId': alb_sg, 'Description': 'Iron Meridian ALB only'}]})
        self.balancer(vpc, subs, alb_sg)

    def ingress(self, sg, kind, port, source):
        rules = aws('ec2', 'describe-security-group-rules', {'Filters': [{'Name': 'group-id', 'Values': [sg]}]})['SecurityGroupRules']
        existing = [r for r in rules if not r['IsEgress']]
        if existing:
            rule, = existing
            check_tags(rule['Tags'], kind)
            assert rule['IpProtocol'] == 'tcp' and rule['FromPort'] == rule['ToPort'] == port
            if 'IpRanges' in source:
                assert rule['CidrIpv4'] == source['IpRanges'][0]['CidrIp']
            else:
                assert rule['ReferencedGroupInfo']['GroupId'] == source['UserIdGroupPairs'][0]['GroupId']
            if self.state.get(kind):
                assert self.state[kind] == rule['SecurityGroupRuleId']
        else:
            rules = aws('ec2', 'authorize-security-group-ingress', {'GroupId': sg, 'IpPermissions': [{'IpProtocol': 'tcp', 'FromPort': port, 'ToPort': port, **source}],
                 'TagSpecifications': spec('security-group-rule', kind)})['SecurityGroupRules']
            self.save(kind, rules[0]['SecurityGroupRuleId'])

    def balancer(self, vpc, subnets, sg):
        def verify_tags(arn, kind):
            row, = aws('elbv2', 'describe-tags', {'ResourceArns': [arn]})['TagDescriptions']
            assert row['ResourceArn'] == arn
            check_tags(row['Tags'], kind)
        def make_lb():
            lb, = aws('elbv2', 'create-load-balancer', {'Name': self.lb_name, 'Subnets': subnets, 'SecurityGroups': [sg], 'Type': 'application',
                     'Scheme': 'internet-facing', 'IpAddressType': 'ipv4', 'Tags': tags('alb')})['LoadBalancers']
            return lb['LoadBalancerArn']
        def verify_lb(arn):
            verify_tags(arn, 'alb')
            lb, = aws('elbv2', 'describe-load-balancers', {'LoadBalancerArns': [arn]})['LoadBalancers']
            assert lb['LoadBalancerName'] == self.lb_name and lb['VpcId'] == vpc and lb['Scheme'] == 'internet-facing' and lb['Type'] == 'application'
            assert set(lb['SecurityGroups']) == {sg} and {a['SubnetId'] for a in lb['AvailabilityZones']} == set(subnets)
            if not self.state.get('alb_dns'):
                self.save('alb_dns', lb['DNSName'])
            else:
                assert self.state['alb_dns'] == lb['DNSName']
        lb = self.ensure('alb', make_lb, verify_lb)
        attrs = {a['Key']: a['Value'] for a in aws('elbv2', 'describe-load-balancer-attributes', {'LoadBalancerArn': lb})['Attributes']}
        change = [{'Key': k, 'Value': v} for k, v in ALB_ATTRIBUTES.items() if attrs.get(k) != v]
        if change:
            aws('elbv2', 'modify-load-balancer-attributes', {'LoadBalancerArn': lb, 'Attributes': change})
        def make_tg():
            tg, = aws('elbv2', 'create-target-group', {'Name': self.lb_name, 'Protocol': 'HTTP', 'Port': PORT, 'VpcId': vpc, 'TargetType': 'ip',
                       'HealthCheckProtocol': 'HTTP', 'HealthCheckPath': '/healthz', 'HealthCheckIntervalSeconds': 15,
                       'HealthCheckTimeoutSeconds': 5, 'HealthyThresholdCount': 2, 'UnhealthyThresholdCount': 2,
                       'Matcher': {'HttpCode': '200'}, 'Tags': tags('targets')})['TargetGroups']
            return tg['TargetGroupArn']
        def verify_tg(arn):
            verify_tags(arn, 'targets')
            tg, = aws('elbv2', 'describe-target-groups', {'TargetGroupArns': [arn]})['TargetGroups']
            assert tg['TargetGroupName'] == self.lb_name and tg['VpcId'] == vpc and tg['TargetType'] == 'ip' and tg['Port'] == PORT
            assert tg['Protocol'] == 'HTTP' and tg['HealthCheckPath'] == '/healthz' and set(tg['LoadBalancerArns']).issubset({lb})
        tg = self.ensure('targets', make_tg, verify_tg)
        attrs = {a['Key']: a['Value'] for a in aws('elbv2', 'describe-target-group-attributes', {'TargetGroupArn': tg})['Attributes']}
        if attrs.get('deregistration_delay.timeout_seconds') != '15':
            aws('elbv2', 'modify-target-group-attributes', {'TargetGroupArn': tg, 'Attributes': [{'Key': 'deregistration_delay.timeout_seconds', 'Value': '15'}]})
        def make_listener():
            assert not aws('elbv2', 'describe-listeners', {'LoadBalancerArn': lb})['Listeners'], 'Unrecorded listener; reconcile before proceeding'
            lis, = aws('elbv2', 'create-listener', {'LoadBalancerArn': lb, 'Protocol': 'HTTPS', 'Port': 443,
                       'SslPolicy': 'ELBSecurityPolicy-TLS13-1-2-2021-06', 'Certificates': [{'CertificateArn': self.cert}],
                       'DefaultActions': [{'Type': 'forward', 'TargetGroupArn': tg}], 'Tags': tags('https')})['Listeners']
            return lis['ListenerArn']
        def verify_listener(arn):
            verify_tags(arn, 'https')
            lis, = aws('elbv2', 'describe-listeners', {'LoadBalancerArn': lb})['Listeners']
            assert lis['ListenerArn'] == arn and lis['Protocol'] == 'HTTPS' and lis['Port'] == 443
            assert lis['DefaultActions'][0]['TargetGroupArn'] == tg and lis['Certificates'][0]['CertificateArn'] == self.cert
        self.ensure('https', make_listener, verify_listener)


def main():
    if len(sys.argv) != 2:
        raise SystemExit(f'Usage: {sys.argv[0]} INVENTORY.json')
    with operation_lock(sys.argv[1]) as inventory:
        deploy = Deployment(inventory)
        with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
            jobs = [pool.submit(action) for action in (deploy.network, deploy.shared)]
            errors = []
            for job in jobs:
                try:
                    job.result()
                except Exception as e:
                    errors.append(str(e))
    if errors:
        raise SystemExit('\n'.join(errors))


if __name__ == '__main__':
    main()
