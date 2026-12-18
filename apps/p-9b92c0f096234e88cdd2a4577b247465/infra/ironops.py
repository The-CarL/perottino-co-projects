#!/usr/bin/env python3
"""Project-only AWS provision/release utility. Run once at a time from the worker."""
import argparse
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone, timedelta
import base64
import fcntl
import hashlib
from html import escape
import http.client
from http.cookies import SimpleCookie
import json
import os
from pathlib import Path
import re
import secrets
import socket
import ssl
import subprocess
import sys
import threading
import time

PRODUCT = 'p-9b92c0f096234e88cdd2a4577b247465'
HOST = 'game.apps.co.carloperottino.com'
ORIGIN = 'https://' + HOST
SUFFIX = 'ironmer'
REGION = 'us-east-1'
VPC_CIDR = '10.107.0.0/24'
PORT = 8080


def env(s):
    return os.environ['PEROTTINO_PROJECT_' + s]


class AwsError(RuntimeError):
    pass


def cli(service, action, *args, data=None):
    cmd = ['aws', '--region', REGION, '--output', 'json', service, action, *args]
    temp = None
    if data is not None:
        # Use protected stdin-backed file rather than process arguments. No secrets in this input.
        import tempfile
        temp = tempfile.TemporaryFile(mode='w+')
        json.dump(data, temp)
        temp.flush()
        temp.seek(0)
        cmd += ['--cli-input-json', f'file:///proc/self/fd/{temp.fileno()}']
    try:
        p = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
                           pass_fds=() if temp is None else (temp.fileno(),))
    finally:
        if temp is not None:
            temp.close()
    if p.returncode:
        msg = p.stderr.strip()
        raise AwsError(f'{service}:{action} ({REGION}): {msg}')
    return json.loads(p.stdout) if p.stdout.strip() else {}


def write(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix('.tmp')
    fd = os.open(tmp, os.O_CREAT | os.O_TRUNC | os.O_WRONLY, 0o600)
    with os.fdopen(fd, 'w') as f:
        json.dump(value, f, indent=2, sort_keys=True)
        f.write('\n')
    os.replace(tmp, path)


def tagmap(tags):
    if isinstance(tags, dict):
        return tags
    return {t.get('Key', t.get('key')): t.get('Value', t.get('value')) for t in tags}


class Project:
    def __init__(self, state_path, *, qa=False):
        self.p = state_path
        self.s = json.loads(self.p.read_text()) if self.p.exists() else {}
        self.lock = threading.Lock()
        self.checked_work_role = None
        self.id = cli('sts', 'get-caller-identity')
        self.account = self.id['Account']
        self.root_name = env('AWS_PREFIX') + SUFFIX
        self.name = self.root_name + ('-qa' if qa else '')
        self.balancer = env('BALANCER_PREFIX') + ('iron-qa' if qa else 'iron-meridian')
        self.base = json.loads(env('AWS_TAGS'))
        self.owner = self.base | {'perottino:application': 'iron-meridian', 'iron-meridian:product': PRODUCT}
        self.lane = {'iron-meridian:lane': 'temporary-qa'} if qa else {}
        self.log = '/ecs/' + self.root_name
        self.registry = f'{self.account}.dkr.ecr.{REGION}.amazonaws.com'
        self.repo = self.registry + '/' + self.root_name
        self.sha = subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=Path(__file__).parent, text=True).strip()
        assert re.fullmatch('[0-9a-f]{40}', self.sha)
        self.now = datetime.now(timezone.utc).isoformat(timespec='seconds')
        if env('DOMAIN') != HOST.split('.', 1)[1]:
            raise RuntimeError('Wrong delegated application domain')
        if self.s and any(self.s.get(k) != v for k, v in self.identity().items()):
            raise RuntimeError('Inventory does not belong to this account/project/region')

    def identity(self):
        return dict(account=self.account, region=REGION, name=self.name,
                    product=PRODUCT, host=HOST, balancer_name=self.balancer)

    def tags(self, sha=None, **extra):
        return self.owner | self.lane | {'iron-meridian:commit': sha or self.sha, 'iron-meridian:created': self.now} | extra

    def array(self, sha=None, lower=False, **extra):
        key, value = ('key', 'value') if lower else ('Key', 'Value')
        return [{key: k, value: v} for k, v in self.tags(sha, **extra).items()]

    def ec2tags(self, typ, label=None):
        return [{'ResourceType': typ, 'Tags': self.array(Name=self.name + (('-' + label) if label else ''))}]

    def save(self, **kw):
        with self.lock:
            self.p.parent.mkdir(parents=True, exist_ok=True)
            fd = os.open(self.p.with_suffix('.lock'), os.O_CREAT | os.O_RDWR, 0o600)
            with os.fdopen(fd, 'w') as lock:
                fcntl.flock(lock, fcntl.LOCK_EX)
                current = json.loads(self.p.read_text()) if self.p.exists() else {}
                if current and any(current.get(k) != v for k, v in self.identity().items()):
                    raise RuntimeError('Inventory changed ownership while operation was running')
                self.s.update(current | self.identity() | kw)
                write(self.p, self.s)
        for k, v in kw.items():
            if isinstance(v, (str, int)):
                print(f'{k}: {v}', flush=True)

    def own(self, tags, label):
        tags = tagmap(tags)
        if any(tags.get(k) != v for k, v in self.owner.items()):
            raise RuntimeError(f'Ownership tags do not match: {label}; no mutation')

    def ec2_owned(self, collection, id_key, value):
        group = cli('ec2', 'describe-' + collection, '--filters', 'Name=' + id_key + ',Values=' + value)[collection.title().replace('-', '')]
        if len(group) != 1:
            raise RuntimeError(f'Expected one owned {collection}: {value}')
        self.own(group[0].get('Tags', []), value)
        return group[0]

    def existing_named(self, collection, name):
        return cli('ec2', 'describe-' + collection, '--filters', 'Name=tag:Name,Values=' + name)[collection.title().replace('-', '')]

    def network(self):
        if 'vpc' not in self.s:
            if self.existing_named('vpcs', self.name):
                raise RuntimeError('VPC name exists without this inventory; do not adopt')
            result = cli('ec2', 'create-vpc', data={'CidrBlock': VPC_CIDR, 'TagSpecifications': self.ec2tags('vpc')})
            self.save(vpc=result['Vpc']['VpcId'])
        vpc = self.s['vpc']
        v = cli('ec2', 'describe-vpcs', '--vpc-ids', vpc)['Vpcs'][0]
        self.own(v.get('Tags', []), vpc)
        if v['CidrBlock'] != VPC_CIDR or v['IsDefault']:
            raise RuntimeError('Unexpected VPC CIDR/default configuration')
        cli('ec2', 'wait', 'vpc-available', '--vpc-ids', vpc)
        def subnet(i, az, cidr):
            key = f'subnet_{i}'
            if key not in self.s:
                label = f'public-{i}'
                if self.existing_named('subnets', self.name + '-' + label):
                    raise RuntimeError(f'Subnet {label} exists without inventory')
                result = cli('ec2', 'create-subnet', data={'VpcId': vpc, 'AvailabilityZone': az, 'CidrBlock': cidr,
                                                              'TagSpecifications': self.ec2tags('subnet', label)})
                self.save(**{key: result['Subnet']['SubnetId']})
            x = cli('ec2', 'describe-subnets', '--subnet-ids', self.s[key])['Subnets'][0]
            self.own(x.get('Tags', []), self.s[key])
            if x['VpcId'] != vpc or x['CidrBlock'] != cidr or x['AvailabilityZone'] != az:
                raise RuntimeError('Subnet placement differs from inventory design')
        def gateway():
            if 'igw' not in self.s:
                if self.existing_named('internet-gateways', self.name + '-public'):
                    raise RuntimeError('Gateway name exists without inventory')
                x = cli('ec2', 'create-internet-gateway', data={'TagSpecifications': self.ec2tags('internet-gateway', 'public')})
                self.save(igw=x['InternetGateway']['InternetGatewayId'])
            igw = self.s['igw']
            x = cli('ec2', 'describe-internet-gateways', '--internet-gateway-ids', igw)['InternetGateways'][0]
            self.own(x.get('Tags', []), igw)
            if any(a['VpcId'] != vpc for a in x['Attachments']):
                raise RuntimeError('Gateway is attached to an unrelated VPC')
            if not x['Attachments']:
                cli('ec2', 'attach-internet-gateway', '--internet-gateway-id', igw, '--vpc-id', vpc)
        def routes():
            if 'rt' not in self.s:
                if self.existing_named('route-tables', self.name + '-public'):
                    raise RuntimeError('Route table name exists without inventory')
                x = cli('ec2', 'create-route-table', data={'VpcId': vpc, 'TagSpecifications': self.ec2tags('route-table', 'public')})
                self.save(rt=x['RouteTable']['RouteTableId'])
        def sg(key, label):
            name = self.name + '-' + label
            if key not in self.s:
                if self.existing_named('security-groups', name):
                    raise RuntimeError(f'Security group {name} exists without inventory')
                x = cli('ec2', 'create-security-group', data={'VpcId': vpc, 'GroupName': name,
                    'Description': 'Iron Meridian ' + label, 'TagSpecifications': self.ec2tags('security-group', label)})
                self.save(**{key: x['GroupId']})
            x = cli('ec2', 'describe-security-groups', '--group-ids', self.s[key])['SecurityGroups'][0]
            self.own(x.get('Tags', []), self.s[key])
            if x['VpcId'] != vpc:
                raise RuntimeError(f'Security group outside VPC: {key}')
        with ThreadPoolExecutor() as pool:
            futures = [pool.submit(fn, *args) for fn, args in [
                (subnet, (1, 'us-east-1a', '10.107.0.0/26')),
                (subnet, (2, 'us-east-1b', '10.107.0.64/26')),
                (gateway, ()), (routes, ()), (sg, ('alb_sg', 'alb')), (sg, ('task_sg', 'task'))]]
            for f in futures:
                f.result()
        rt = self.s['rt']
        x = cli('ec2', 'describe-route-tables', '--route-table-ids', rt)['RouteTables'][0]
        self.own(x.get('Tags', []), rt)
        if x['VpcId'] != vpc or any(a.get('Main') or a.get('SubnetId') not in (self.s['subnet_1'], self.s['subnet_2']) for a in x['Associations']):
            raise RuntimeError('Route table placement or associations changed')
        default = [r for r in x['Routes'] if r.get('DestinationCidrBlock') == '0.0.0.0/0']
        if default and default[0].get('GatewayId') != self.s['igw']:
            raise RuntimeError('Unexpected default route')
        if not default:
            cli('ec2', 'create-route', '--route-table-id', rt, '--destination-cidr-block', '0.0.0.0/0', '--gateway-id', self.s['igw'])
        for subnet_id in (self.s['subnet_1'], self.s['subnet_2']):
            if subnet_id not in [a.get('SubnetId') for a in x['Associations']]:
                other = cli('ec2', 'describe-route-tables', '--filters', 'Name=association.subnet-id,Values=' + subnet_id)['RouteTables']
                if other:
                    raise RuntimeError('Public subnet already has a different explicit route table')
                cli('ec2', 'associate-route-table', '--route-table-id', rt, '--subnet-id', subnet_id)
        self.security_rules()

    def security_rules(self):
        alb, task = self.s['alb_sg'], self.s['task_sg']
        def spec(port, *, ip=None, sg=None):
            return {'IpProtocol': 'tcp', 'FromPort': port, 'ToPort': port} | (
                {'IpRanges': [{'CidrIp': ip}]} if ip else {'UserIdGroupPairs': [{'GroupId': sg}]})
        def reconcile(group, direction, expect, cidr, source, port):
            x = cli('ec2', 'describe-security-group-rules', '--filters', 'Name=group-id,Values=' + group)['SecurityGroupRules']
            rules = [r for r in x if r['IsEgress'] == (direction == 'egress')]
            matches = [r for r in rules if r['IpProtocol'] == 'tcp' and r.get('FromPort') == r.get('ToPort') == port
                       and r.get('CidrIpv4') == cidr and r.get('ReferencedGroupInfo', {}).get('GroupId') == source]
            extras = [r for r in rules if r not in matches]
            for r in extras:
                if not (direction == 'egress' and r['IpProtocol'] == '-1' and r.get('CidrIpv4') == '0.0.0.0/0' and not r.get('Tags')):
                    raise RuntimeError(f'Unexpected rule {r["SecurityGroupRuleId"]} on {group}; refusing changes')
            if matches:
                self.own(matches[0].get('Tags', []), matches[0]['SecurityGroupRuleId'])
            else:
                cli('ec2', 'authorize-security-group-' + direction, data={
                    'GroupId': group, 'IpPermissions': [expect], 'TagSpecifications': self.ec2tags('security-group-rule', direction)})
            for r in extras:
                cli('ec2', 'revoke-security-group-' + direction, '--group-id', group, '--security-group-rule-ids', r['SecurityGroupRuleId'])
        with ThreadPoolExecutor() as pool:
            fs = [pool.submit(reconcile, *args) for args in [
                (alb, 'ingress', spec(443, ip='0.0.0.0/0'), '0.0.0.0/0', None, 443),
                (alb, 'egress', spec(PORT, sg=task), None, task, PORT),
                (task, 'ingress', spec(PORT, sg=alb), None, alb, PORT),
                (task, 'egress', spec(443, ip='0.0.0.0/0'), '0.0.0.0/0', None, 443)]]
            for f in fs:
                f.result()

    def foundation(self):
        def registry():
            try:
                result = cli('ecr', 'describe-repositories', '--repository-names', self.name)['repositories'][0]
            except AwsError as e:
                if 'RepositoryNotFoundException' not in str(e):
                    raise
                result = cli('ecr', 'create-repository', data={'repositoryName': self.name,
                    'tags': self.array(), 'imageTagMutability': 'IMMUTABLE',
                    'imageScanningConfiguration': {'scanOnPush': True},
                    'encryptionConfiguration': {'encryptionType': 'AES256'}})['repository']
                self.save(ecr=result['repositoryArn'])
            if result['repositoryArn'] != self.s.get('ecr'):
                raise RuntimeError('Repository without matching inventory')
            self.own(cli('ecr', 'list-tags-for-resource', '--resource-arn', self.s['ecr'])['tags'], 'ECR')
            if result['imageTagMutability'] != 'IMMUTABLE':
                raise RuntimeError('ECR tags must be immutable')
        def cluster():
            clusters = cli('ecs', 'describe-clusters', '--clusters', self.name, '--include', 'TAGS')['clusters']
            if not clusters or clusters[0]['status'] == 'INACTIVE':
                result = cli('ecs', 'create-cluster', data={'clusterName': self.name, 'tags': self.array(lower=True)})['cluster']
                self.save(cluster=result['clusterArn'])
            else:
                result = clusters[0]
            if result['clusterArn'] != self.s.get('cluster'):
                raise RuntimeError('Cluster without matching inventory')
            self.own(result['tags'], 'ECS cluster')
        def logs():
            groups = cli('logs', 'describe-log-groups', '--log-group-name-prefix', self.log)['logGroups']
            matches = [g for g in groups if g['logGroupName'] == self.log]
            if not matches:
                cli('logs', 'create-log-group', data={'logGroupName': self.log, 'tags': self.tags()})
                self.save(log_group=self.log)
            if self.s.get('log_group') != self.log:
                raise RuntimeError('Log group without matching inventory')
            self.own(cli('logs', 'list-tags-log-group', '--log-group-name', self.log)['tags'], 'logs')
            cli('logs', 'put-retention-policy', '--log-group-name', self.log, '--retention-in-days', '14')
        with ThreadPoolExecutor() as pool:
            fs = [pool.submit(fn) for fn in (registry, cluster, logs, self.network)]
            for f in fs:
                f.result()

    def repository(self):
        r = cli('ecr', 'describe-repositories', '--repository-names', self.root_name)['repositories'][0]
        if (r['repositoryUri'] != self.repo or r['repositoryArn'] != self.s.get('ecr')
            or r['imageTagMutability'] != 'IMMUTABLE'):
            raise RuntimeError('Repository does not match immutable project inventory')
        self.own(cli('ecr', 'list-tags-for-resource', '--resource-arn', self.s['ecr'])['tags'], 'ECR')
        return self.repo

    def elb_owned(self, arn):
        self.own(cli('elbv2', 'describe-tags', '--resource-arns', arn)['TagDescriptions'][0]['Tags'], arn)

    def balancers(self):
        cert_arn = env('CERTIFICATE_ARN')
        if cert_arn.split(':')[3:5] != [REGION, self.account]:
            raise RuntimeError('Certificate is not the region/account supplied for this application')
        cert = cli('acm', 'describe-certificate', '--certificate-arn', cert_arn)['Certificate']
        if cert['Status'] != 'ISSUED' or not ({HOST, '*.' + env('DOMAIN')} & set(cert['SubjectAlternativeNames'])):
            raise RuntimeError('Certificate does not cover exact app origin')
        def alb():
            try:
                x = cli('elbv2', 'describe-load-balancers', '--names', self.balancer)['LoadBalancers'][0]
            except AwsError as e:
                if 'LoadBalancerNotFound' not in str(e):
                    raise
                x = cli('elbv2', 'create-load-balancer', data={
                    'Name': self.balancer, 'Subnets': [self.s['subnet_1'], self.s['subnet_2']],
                    'SecurityGroups': [self.s['alb_sg']], 'Scheme': 'internet-facing',
                    'IpAddressType': 'ipv4', 'Type': 'application', 'Tags': self.array()})['LoadBalancers'][0]
                self.save(alb=x['LoadBalancerArn'], alb_dns=x['DNSName'])
            if x['LoadBalancerArn'] != self.s.get('alb') or x['DNSName'] != self.s.get('alb_dns') or x['VpcId'] != self.s['vpc']:
                raise RuntimeError('ALB mismatch')
            self.elb_owned(self.s['alb'])
            if (set(x['SecurityGroups']) != {self.s['alb_sg']} or
                {a['SubnetId'] for a in x['AvailabilityZones']} != {self.s['subnet_1'], self.s['subnet_2']}):
                raise RuntimeError('ALB attachments differ from inventory')
            cli('elbv2', 'modify-load-balancer-attributes', data={'LoadBalancerArn': self.s['alb'],
                'Attributes': [{'Key': 'idle_timeout.timeout_seconds', 'Value': '75'},
                    {'Key': 'routing.http.drop_invalid_header_fields.enabled', 'Value': 'true'},
                    {'Key': 'routing.http.xff_header_processing.mode', 'Value': 'append'},
                    {'Key': 'routing.http.xff_client_port.enabled', 'Value': 'false'}]})
        def target():
            try:
                x = cli('elbv2', 'describe-target-groups', '--names', self.balancer)['TargetGroups'][0]
            except AwsError as e:
                if 'TargetGroupNotFound' not in str(e):
                    raise
                x = cli('elbv2', 'create-target-group', data={
                    'Name': self.balancer, 'VpcId': self.s['vpc'], 'Protocol': 'HTTP', 'Port': PORT,
                    'TargetType': 'ip', 'HealthCheckProtocol': 'HTTP', 'HealthCheckPath': '/healthz',
                    'HealthCheckIntervalSeconds': 10, 'HealthCheckTimeoutSeconds': 4,
                    'HealthyThresholdCount': 2, 'UnhealthyThresholdCount': 2, 'Matcher': {'HttpCode': '200'},
                    'Tags': self.array()})['TargetGroups'][0]
                self.save(target=x['TargetGroupArn'])
            if x['TargetGroupArn'] != self.s.get('target') or x['VpcId'] != self.s['vpc'] or x['Port'] != PORT or x['TargetType'] != 'ip':
                raise RuntimeError('Target group mismatch')
            self.elb_owned(self.s['target'])
            if x.get('LoadBalancerArns') and x['LoadBalancerArns'] != [self.s.get('alb')]:
                raise RuntimeError('Target is attached to a different load balancer')
            cli('elbv2', 'modify-target-group-attributes', data={'TargetGroupArn': self.s['target'],
                'Attributes': [{'Key': 'deregistration_delay.timeout_seconds', 'Value': '10'}]})
        with ThreadPoolExecutor() as pool:
            fs = [pool.submit(fn) for fn in (alb, target)]
            for f in fs:
                f.result()
        listeners = cli('elbv2', 'describe-listeners', '--load-balancer-arn', self.s['alb'])['Listeners']
        if not listeners:
            result = cli('elbv2', 'create-listener', data={'LoadBalancerArn': self.s['alb'],
                'Protocol': 'HTTPS', 'Port': 443, 'Certificates': [{'CertificateArn': cert_arn}],
                'SslPolicy': 'ELBSecurityPolicy-TLS13-1-2-2021-06',
                'DefaultActions': [{'Type': 'fixed-response', 'FixedResponseConfig': {
                    'StatusCode': '404', 'ContentType': 'text/plain', 'MessageBody': 'Not found'}}],
                'Tags': self.array()})['Listeners'][0]
            self.save(listener=result['ListenerArn'])
        else:
            if len(listeners) != 1:
                raise RuntimeError('Unexpected extra listener')
            result = listeners[0]
        if (result['ListenerArn'] != self.s.get('listener') or result['Protocol'] != 'HTTPS' or result['Port'] != 443
            or result['DefaultActions'][0]['Type'] != 'fixed-response' or result['Certificates'][0]['CertificateArn'] != cert_arn):
            raise RuntimeError('Listener mismatch')
        self.elb_owned(self.s['listener'])
        rules = cli('elbv2', 'describe-rules', '--listener-arn', self.s['listener'])['Rules']
        custom = [r for r in rules if not r['IsDefault']]
        if not custom:
            result = cli('elbv2', 'create-rule', data={'ListenerArn': self.s['listener'], 'Priority': 10,
                'Conditions': [{'Field': 'host-header', 'HostHeaderConfig': {'Values': [HOST]}}],
                'Actions': [{'Type': 'forward', 'TargetGroupArn': self.s['target']}], 'Tags': self.array()})['Rules'][0]
            self.save(host_rule=result['RuleArn'])
        elif (len(custom) != 1 or custom[0]['RuleArn'] != self.s.get('host_rule') or
              custom[0]['Conditions'][0]['Values'] != [HOST] or custom[0]['Actions'][0]['TargetGroupArn'] != self.s['target']):
            raise RuntimeError('HTTPS host route mismatch')
        self.elb_owned(self.s['host_rule'])

    def service(self, *, absent=False):
        x = cli('ecs', 'describe-services', '--cluster', self.s['cluster'], '--services', self.name, '--include', 'TAGS')
        service = x['services'][0] if x['services'] else None
        if absent and (not service or service['status'] == 'INACTIVE') and 'service' not in self.s:
            return None
        if not service or service['serviceArn'] != self.s.get('service') or service['status'] != 'ACTIVE':
            raise RuntimeError('Service does not match project inventory')
        self.own(service.get('tags', []), self.name)
        net = service['networkConfiguration']['awsvpcConfiguration']
        dc = service['deploymentConfiguration']
        if (service['clusterArn'] != self.s['cluster'] or service['launchType'] != 'FARGATE'
            or net.get('assignPublicIp') != 'ENABLED' or set(net['subnets']) != {self.s['subnet_1'], self.s['subnet_2']}
            or net['securityGroups'] != [self.s['task_sg']] or len(service['loadBalancers']) != 1
            or service['loadBalancers'][0] != self.service_lb() or dc['minimumHealthyPercent'] != 0
            or dc['maximumPercent'] != 100 or service['desiredCount'] not in (0, 1)):
            raise RuntimeError('Service configuration no longer matches single-task project design')
        return service

    def service_lb(self):
        return {'targetGroupArn': self.s['target'], 'containerName': 'arena', 'containerPort': PORT}

    def check_dependencies(self):
        def cluster():
            c = cli('ecs', 'describe-clusters', '--clusters', self.s['cluster'], '--include', 'TAGS')['clusters'][0]
            if c['clusterArn'] != self.s['cluster'] or c['status'] != 'ACTIVE':
                raise RuntimeError('Expected active inventory cluster')
            self.own(c['tags'], 'ECS cluster')
        def net():
            subnets = cli('ec2', 'describe-subnets', '--subnet-ids', self.s['subnet_1'], self.s['subnet_2'])['Subnets']
            groups = cli('ec2', 'describe-security-groups', '--group-ids', self.s['task_sg'], self.s['alb_sg'])['SecurityGroups']
            if len(subnets) != 2 or len(groups) != 2 or any(x['VpcId'] != self.s['vpc'] for x in subnets + groups):
                raise RuntimeError('Network attachments differ from inventory')
            for x in subnets + groups:
                self.own(x['Tags'], x.get('SubnetId', x.get('GroupId')))
            v = cli('ec2', 'describe-vpcs', '--vpc-ids', self.s['vpc'])['Vpcs'][0]
            self.own(v['Tags'], self.s['vpc'])
            task = next(g for g in groups if g['GroupId'] == self.s['task_sg'])
            if len(task['IpPermissions']) != 1:
                raise RuntimeError('Task security group must have exactly one ingress rule')
            r = task['IpPermissions'][0]
            if (r['IpProtocol'] != 'tcp' or r['FromPort'] != PORT or r['ToPort'] != PORT
                or r.get('IpRanges') or r.get('PrefixListIds') or r.get('Ipv6Ranges')
                or [x['GroupId'] for x in r.get('UserIdGroupPairs', [])] != [self.s['alb_sg']]):
                raise RuntimeError('Task ingress must be restricted to the owned ALB')
        def elb():
            arns = {self.s['alb'], self.s['listener'], self.s['host_rule'], self.s['target']}
            with ThreadPoolExecutor() as pool:
                calls = [pool.submit(cli, 'elbv2', *args) for args in [
                    ('describe-tags', '--resource-arns', *sorted(arns)),
                    ('describe-target-groups', '--target-group-arns', self.s['target']),
                    ('describe-load-balancers', '--load-balancer-arns', self.s['alb']),
                    ('describe-load-balancer-attributes', '--load-balancer-arn', self.s['alb']),
                    ('describe-rules', '--listener-arn', self.s['listener']),
                ]]
                tagged, target, alb, attributes, rules = [f.result() for f in calls]
            if {x['ResourceArn'] for x in tagged['TagDescriptions']} != arns:
                raise RuntimeError('Unable to verify ALB resource ownership')
            for x in tagged['TagDescriptions']:
                self.own(x['Tags'], x['ResourceArn'])
            t = target['TargetGroups'][0]
            a = alb['LoadBalancers'][0]
            attrs = {x['Key']: x['Value'] for x in attributes['Attributes']}
            routes = rules['Rules']
            route = [x for x in routes if not x['IsDefault']]
            if (t['LoadBalancerArns'] != [self.s['alb']] or t['VpcId'] != self.s['vpc'] or
                t['HealthCheckPath'] != '/healthz' or t['Port'] != PORT or t['TargetType'] != 'ip' or
                a['DNSName'] != self.s['alb_dns'] or a['VpcId'] != self.s['vpc'] or
                set(a['SecurityGroups']) != {self.s['alb_sg']} or
                {x['SubnetId'] for x in a['AvailabilityZones']} != {self.s['subnet_1'], self.s['subnet_2']} or
                attrs.get('routing.http.xff_header_processing.mode') != 'append' or
                attrs.get('routing.http.xff_client_port.enabled') != 'false' or
                len(route) != 1 or route[0]['RuleArn'] != self.s['host_rule'] or
                route[0]['Conditions'][0]['Values'] != [HOST] or route[0]['Actions'][0]['TargetGroupArn'] != self.s['target']):
                raise RuntimeError('ALB, target and HTTPS host route no longer match inventory')
        def logs():
            self.own(cli('logs', 'list-tags-log-group', '--log-group-name', self.log)['tags'], self.log)
        with ThreadPoolExecutor() as pool:
            fs = [pool.submit(fn) for fn in (self.repository, cluster, net, elb, logs)]
            for f in fs:
                f.result()

    def validate_config(self, config):
        expected = {
            'IRON_COGNITO_POOL_ID': REGION + r'_[A-Za-z0-9]+',
            'IRON_COGNITO_CLIENT_ID': r'[a-z0-9]{8,128}',
            'IRON_COGNITO_SECRET_ID': rf'arn:aws:secretsmanager:{REGION}:{self.account}:secret:'
                                      + re.escape(env('SECRET_PREFIX')) + r'[A-Za-z0-9/_+=.@-]+',
            'IRON_DDB_TABLE': re.escape(env('AWS_PREFIX')) + r'[A-Za-z0-9_.-]+',
        }
        if 'IRON_ADMIN_EMAIL_SHA256' in config:
            expected['IRON_ADMIN_EMAIL_SHA256'] = r'[a-f0-9]{64}'
        if 'IRON_ADMIN_ENABLED' in config:
            expected['IRON_ADMIN_ENABLED'] = '0'
        if not isinstance(config, dict) or set(config) != set(expected) or any(not isinstance(config[k], str) or not re.fullmatch(p, config[k])
                                               for k, p in expected.items()):
            raise RuntimeError('Configuration must contain only expected non-secret resource identifiers')
        def own_dependency(tags):
            tags = tagmap(tags)
            if any(tags.get(k) != v for k, v in self.base.items()) or tags.get('perottino:application') != 'iron-meridian':
                raise RuntimeError('Identity/data dependency lacks expected ownership')
        def cognito():
            pool, ident = config['IRON_COGNITO_POOL_ID'], config['IRON_COGNITO_CLIENT_ID']
            x = cli('cognito-idp', 'describe-user-pool', '--user-pool-id', pool)['UserPool']
            own_dependency(x['UserPoolTags'])
            client = cli('cognito-idp', 'describe-user-pool-client', '--user-pool-id', pool, '--client-id', ident,
                         '--query', 'UserPoolClient.{ClientId:ClientId,UserPoolId:UserPoolId}')
            if client != {'ClientId': ident, 'UserPoolId': pool}:
                raise RuntimeError('Unexpected identity client')
        def data():
            table = cli('dynamodb', 'describe-table', '--table-name', config['IRON_DDB_TABLE'])['Table']
            if table['TableStatus'] != 'ACTIVE' or f':{self.account}:' not in table['TableArn']:
                raise RuntimeError('Progress table not active/owned')
            own_dependency(cli('dynamodb', 'list-tags-of-resource', '--resource-arn', table['TableArn'])['Tags'])
        def secret():
            x = cli('secretsmanager', 'describe-secret', '--secret-id', config['IRON_COGNITO_SECRET_ID'])
            own_dependency(x['Tags'])
            if x['ARN'] != config['IRON_COGNITO_SECRET_ID'] or x.get('DeletedDate'):
                raise RuntimeError('Identity secret resource does not match configuration')
        with ThreadPoolExecutor() as pool:
            fs = [pool.submit(fn) for fn in (cognito, data, secret)]
            for f in fs:
                f.result()

    def work_task_role_parameters(self):
        return ('/factory/' + env('AWS_SCOPE') + '/work/', {
            'Version': '2012-10-17',
            'Statement': [{'Effect': 'Allow', 'Principal': {'Service': 'ecs-tasks.amazonaws.com'},
                           'Action': 'sts:AssumeRole', 'Condition': {
                               'StringEquals': {'aws:SourceAccount': self.account},
                               # ECS does not support scoping this condition to a specific cluster.
                               'ArnLike': {'aws:SourceArn': f'arn:aws:ecs:{REGION}:{self.account}:*'}}}]
        })

    def verify_work_task_role(self, *, check_attachments=True):
        item = self.s.get('work_task_role')
        if not item:
            raise RuntimeError('No inventory-owned ECS workload role')
        name, roleid, arn = [item[k] for k in ('name', 'id', 'arn')]
        if check_attachments and self.checked_work_role == (roleid, arn):
            return arn
        path, trust = self.work_task_role_parameters()
        prefix = env('AWS_PREFIX')
        role = cli('iam', 'get-role', '--role-name', name)['Role']
        self.own(role['Tags'], arn)
        if (not re.fullmatch(re.escape(prefix) + 'e[a-f0-9]{' + str(min(16, 63 - len(prefix))) + '}', name)
            or role['RoleId'] != roleid or role['Arn'] != arn or role['Path'] != path
            or role['AssumeRolePolicyDocument'] != trust
            or role.get('PermissionsBoundary', {}).get('PermissionsBoundaryArn') != env('ROLE_BOUNDARY_ARN')):
            raise RuntimeError('ECS workload role no longer matches its original identity, trust, or boundary')
        if check_attachments:
            policy = cli('iam', 'list-attached-role-policies', '--role-name', name)
            inline = cli('iam', 'list-role-policies', '--role-name', name)
            if [p['PolicyArn'] for p in policy['AttachedPolicies']] != [env('ROLE_POLICY_ARN')] or inline['PolicyNames']:
                raise RuntimeError('Unexpected ECS workload role policy attachments')
            self.checked_work_role = (roleid, arn)
        return arn

    def provision_work_task_role(self):
        # Scoped fallback only: leave both installation roles unchanged.
        if 'work_task_role' not in self.s:
            if 'work_task_role_creation_intent' in self.s:
                raise RuntimeError('Reconcile the recorded IAM CreateRole intent and exact name before retry')
            path, trust = self.work_task_role_parameters()
            prefix = env('AWS_PREFIX')
            suffix_len = min(16, 63 - len(prefix))
            name = prefix + 'e' + secrets.token_hex(8)[:suffix_len]
            self.save(work_task_role_creation_intent={'name': name, 'at': self.now})
            role = cli('iam', 'create-role', data={
                'RoleName': name, 'Path': path, 'AssumeRolePolicyDocument': json.dumps(trust),
                'PermissionsBoundary': env('ROLE_BOUNDARY_ARN'), 'Tags': self.array()})['Role']
            self.save(work_task_role={'name': name, 'id': role['RoleId'], 'arn': role['Arn']})
        self.verify_work_task_role(check_attachments=False)
        name = self.s['work_task_role']['name']
        attached = cli('iam', 'list-attached-role-policies', '--role-name', name)['AttachedPolicies']
        if not attached:
            cli('iam', 'attach-role-policy', '--role-name', name, '--policy-arn', env('ROLE_POLICY_ARN'))
        print('Verified scoped ECS work role: ' + self.verify_work_task_role(), flush=True)

    def revision(self, arn, *, expected_task_role=None):
        x = cli('ecs', 'describe-task-definition', '--task-definition', arn, '--include', 'TAGS',
            '--query', '{tags:tags,arn:taskDefinition.taskDefinitionArn,family:taskDefinition.family,' +
            'status:taskDefinition.status,images:taskDefinition.containerDefinitions[].image,' +
            'execution:taskDefinition.executionRoleArn,taskRole:taskDefinition.taskRoleArn}')
        self.own(x['tags'], arn)
        t = tagmap(x['tags'])
        release = t.get('iron-meridian:commit')
        mode = t.get('iron-meridian:mode')
        role = x['taskRole']
        work = self.s.get('work_task_role', {}).get('arn')
        if mode == 'production':
            role_ok = bool(role) and role in (env('ECS_TASK_ROLE_ARN'), work)
        else:
            role_ok = role is None
        if expected_task_role is not None:
            role_ok = role_ok and role == expected_task_role
        if (x['arn'] != arn or x['family'] != self.root_name or x['status'] != 'ACTIVE'
            or len(x['images']) != 1 or not re.fullmatch(re.escape(self.repo) + r'@sha256:[a-f0-9]{64}', x['images'][0])
            or not re.fullmatch(r'[a-f0-9]{40}', release or '') or mode not in ('probe', 'production')
            or x['execution'] != env('ECS_EXECUTION_ROLE_ARN')
            or not role_ok):
            raise RuntimeError('Unexpected task revision, roles or image')
        if role and role == work:
            self.verify_work_task_role()
        return {'arn': arn, 'image': x['images'][0], 'sha': release, 'mode': mode}

    def register(self, sha, mode, config, task_role=None):
        tag = sha if mode == 'production' else 'probe-' + sha
        results = cli('ecr', 'describe-images', '--repository-name', self.name, '--image-ids', 'imageTag=' + tag)['imageDetails']
        digest = results[0]['imageDigest']
        if not re.fullmatch(r'sha256:[a-f0-9]{64}', digest):
            raise RuntimeError('Image does not have a valid digest')
        image = self.repo + '@' + digest
        if mode == 'production':
            self.validate_config(config)
        task_env = {
            'PORT': str(PORT), 'NODE_ENV': 'production', 'RELEASE_SHA': tag, 'PUBLIC_ORIGIN': ORIGIN,
            'TRUST_ALB': '1', 'APP_METRICS_NAMESPACE': self.name,
        }
        if mode == 'production':
            task_env |= {'IRON_ORIGIN': ORIGIN, 'IRON_TRUST_ALB': '1'} | config
        task = cli('ecs', 'register-task-definition', data={
            'family': self.name, 'networkMode': 'awsvpc', 'requiresCompatibilities': ['FARGATE'],
            'executionRoleArn': env('ECS_EXECUTION_ROLE_ARN'),
            **({'taskRoleArn': task_role or env('ECS_TASK_ROLE_ARN')} if mode == 'production' else {}),
            'cpu': '256', 'memory': '512', 'runtimePlatform': {'operatingSystemFamily': 'LINUX', 'cpuArchitecture': 'X86_64'},
            'containerDefinitions': [{'name': 'arena', 'image': image, 'essential': True,
                'user': '1000:1000', 'workingDirectory': '/app', 'readonlyRootFilesystem': True,
                'linuxParameters': {'initProcessEnabled': True}, 'stopTimeout': 15,
                'command': ['node', '/app/server.mjs'], 'portMappings': [{'containerPort': PORT, 'protocol': 'tcp'}],
                'environment': [{'name': k, 'value': v} for k, v in sorted(task_env.items())],
                'logConfiguration': {'logDriver': 'awslogs', 'options': {'awslogs-group': self.log,
                    'awslogs-region': REGION, 'awslogs-stream-prefix': 'arena', 'mode': 'non-blocking',
                    'max-buffer-size': '4m'}}}],
            'tags': self.array(sha, lower=True, **{'iron-meridian:mode': mode})
        }, *('--query', 'taskDefinition.taskDefinitionArn'))
        expected_role = (task_role or env('ECS_TASK_ROLE_ARN')) if mode == 'production' else None
        result = self.revision(task, expected_task_role=expected_role)
        if result['sha'] != sha or result['image'] != image or result['mode'] != mode:
            raise RuntimeError('New task definition does not match the selected image')
        return result

    def set_task(self, revision, service):
        revision = self.revision(revision['arn'])
        if self.s.get('dns') and revision['mode'] != 'production':
            raise RuntimeError('Refusing to route public DNS to a probe')
        if service is None:
            x = cli('ecs', 'create-service', data={
                'cluster': self.s['cluster'], 'serviceName': self.name, 'taskDefinition': revision['arn'],
                'launchType': 'FARGATE', 'platformVersion': '1.4.0', 'desiredCount': 1, 'propagateTags': 'SERVICE',
                'deploymentConfiguration': {'minimumHealthyPercent': 0, 'maximumPercent': 100,
                                            'deploymentCircuitBreaker': {'enable': True, 'rollback': True}},
                'healthCheckGracePeriodSeconds': 30,
                'networkConfiguration': {'awsvpcConfiguration': {'subnets': [self.s['subnet_1'], self.s['subnet_2']],
                    'securityGroups': [self.s['task_sg']], 'assignPublicIp': 'ENABLED'}},
                'loadBalancers': [self.service_lb()], 'tags': self.array(lower=True)
            }, *('--query', 'service.serviceArn'))
            self.save(service=x)
        elif service['taskDefinition'] != revision['arn'] or service['desiredCount'] != 1:
            cli('ecs', 'update-service', '--cluster', self.s['cluster'], '--service', self.s['service'],
                '--task-definition', revision['arn'], '--desired-count', '1', '--query', 'service.serviceArn')
        self.save(candidate=revision)

    def target_health(self):
        return cli('elbv2', 'describe-target-health', '--target-group-arn', self.s['target'])['TargetHealthDescriptions']

    def await_release(self, revision):
        clock = time.monotonic()
        successive = 0
        while time.monotonic() - clock < 420:
            service = self.service()
            primary = next(x for x in service['deployments'] if x['status'] == 'PRIMARY')
            targets = self.target_health()
            states = [x['TargetHealth']['State'] for x in targets]
            print(f"ECS primary={primary['taskDefinition'].rsplit(':', 1)[-1]} "
                  f"rollout={primary.get('rolloutState')} desired={service['desiredCount']} running={service['runningCount']} "
                  f"pending={service['pendingCount']} targets={states}", flush=True)
            if states.count('healthy') > 1 or service['runningCount'] > 1:
                raise RuntimeError('Single authoritative arena invariant violated')
            if ((primary['taskDefinition'] != revision['arn'] and time.monotonic() - clock > 35)
                or primary.get('rolloutState') == 'FAILED'):
                raise RuntimeError('Deployment failed or ECS activated a different revision')
            if (primary['taskDefinition'] == revision['arn'] and primary.get('rolloutState') == 'COMPLETED' and len(service['deployments']) == 1 and
                service['runningCount'] == 1 and service['pendingCount'] == 0 and states == ['healthy']):
                return
            successive += 1
            time.sleep(min(8 + successive, 15))
        raise RuntimeError('Time budget expired before exact revision and target reached a stable state')

    def deploy(self, sha, mode, config_path, new_revision=False, use_work_role=False, preflight_only=False):
        if not re.fullmatch(r'[a-f0-9]{40}', sha):
            raise RuntimeError('Provide an exact reviewed or infrastructure Git object SHA')
        self.check_dependencies()
        s = self.service(absent=True)
        c = self.s.get('candidate', {})
        role = None
        if mode == 'production' and (use_work_role or self.s.get('use_work_task_role')):
            role = self.verify_work_task_role()
        config = json.loads(config_path.read_text()) if mode == 'production' else {}
        fingerprint = hashlib.sha256(json.dumps(config, sort_keys=True).encode()).hexdigest()
        binding = {k: config[k] for k in ('IRON_COGNITO_POOL_ID', 'IRON_DDB_TABLE') if k in config}
        if mode == 'production' and self.s.get('identity_binding') not in (None, binding):
            raise RuntimeError('Cognito pool or progress table changed; an account/data migration is required')
        if preflight_only and (not role or not s or self.s.get('use_work_task_role')):
            raise RuntimeError('Isolated preflight requires an existing service and a new project work role')
        switching_role = bool(role and not self.s.get('use_work_task_role'))
        same_deployment = s and c.get('sha') == sha and c.get('mode') == mode and s['taskDefinition'] == c.get('arn')
        if same_deployment and not (new_revision or switching_role):
            if mode == 'production':
                # A fixed revision includes the runtime settings as registered. Do not reuse when those changed.
                if self.s.get('candidate_settings_sha256') != fingerprint:
                    raise RuntimeError('Fixed revision settings changed; explicitly register a newer revision')
            revision = self.revision(c['arn'], expected_task_role=role)
        else:
            pending = self.s.get('pending_work_role_revision', {})
            if switching_role and not new_revision and pending.get('settings') == fingerprint and pending.get('revision', {}).get('sha') == sha:
                self.validate_config(config)
                revision = self.revision(pending['revision']['arn'], expected_task_role=role)
                if revision != pending['revision']:
                    raise RuntimeError('Prepared work-role task revision does not match inventory')
            else:
                revision = self.register(sha, mode, config, role)
                if switching_role:
                    self.save(pending_work_role_revision={'revision': revision, 'settings': fingerprint})
            if switching_role and s and self.s.get('runtime_dependencies_verified', {}).get('revision') != revision['arn']:
                self.verify_runtime_for(s, revision)
            if preflight_only:
                print('Work-role dependency preflight passed; serving ECS revision unchanged', flush=True)
                return
            self.set_task(revision, s)
            self.save(candidate_settings_sha256=fingerprint)
            if mode == 'production':
                self.save(identity_binding=binding, use_work_task_role=bool(role))
        self.await_release(revision)

    def verify_runtime(self):
        self.check_dependencies()
        svc = self.service()
        revision = self.revision(svc['taskDefinition'])
        if revision['mode'] != 'production' or revision != self.s.get('candidate'):
            raise RuntimeError('Runtime check requires the selected production revision')
        self.verify_runtime_for(svc, revision)

    def verify_runtime_for(self, svc, revision):
        # Isolated one-shot process using the candidate image and role, no listener/arena/public endpoint.
        source = '''
          import { SecretsManagerClient, GetSecretValueCommand } from '@aws-sdk/client-secrets-manager';
          import { DynamoDBClient, GetItemCommand } from '@aws-sdk/client-dynamodb';
          const c = new SecretsManagerClient({region: 'us-east-1', maxAttempts: 2});
          const d = new DynamoDBClient({region: 'us-east-1', maxAttempts: 2});
          try {
            const operations = ['secretsmanager:GetSecretValue', 'dynamodb:GetItem'];
            const results = await Promise.allSettled([
              c.send(new GetSecretValueCommand({ SecretId: process.env.IRON_COGNITO_SECRET_ID }),
                     { abortSignal: AbortSignal.timeout(10_000) }).then(x => {
                if (!x.SecretString && !x.SecretBinary?.length) throw new Error('Empty secret');
              }),
              d.send(new GetItemCommand({TableName: process.env.IRON_DDB_TABLE, Key: {pk: {S: 'ops#readiness'}},
                       ProjectionExpression: 'pk', ConsistentRead: true}), { abortSignal: AbortSignal.timeout(10_000) }),
            ]);
            for (const [i, result] of results.entries()) {
              const err = result.reason?.name;
              const code = result.status === 'fulfilled' ? 'ok'
                : /^(AccessDeniedException|ResourceNotFoundException|AbortError)$/.test(err) ? err : 'internal';
              console.log(JSON.stringify({event:'deployment.dependency-check', operation:operations[i], code}));
              if (code !== 'ok') process.exitCode = 1;
            }
          } finally { c.destroy(); d.destroy(); }
        '''
        task = cli('ecs', 'run-task', data={
            'cluster': self.s['cluster'], 'taskDefinition': revision['arn'],
            'count': 1, 'launchType': 'FARGATE', 'platformVersion': '1.4.0',
            'networkConfiguration': svc['networkConfiguration'],
            'overrides': {'containerOverrides': [{'name': 'arena', 'command': ['node', '--input-type=module', '-e', source]}]},
            'startedBy': 'iron-meridian-dependency-check',
            'tags': self.array(revision['sha'], lower=True, **{'iron-meridian:mode': 'dependency-check'})
        }, *('--query', '{tasks:tasks[].taskArn,failed:failures[].reason}'))
        if task['failed'] or len(task['tasks']) != 1:
            raise RuntimeError(f"Runtime dependency check did not place exactly one task: {task['failed']}")
        arn = task['tasks'][0]
        print('Placed isolated runtime dependency check ' + arn, flush=True)
        self.save(runtime_dependency_attempt={'task': arn, 'revision': revision['arn'], 'at': self.now})
        end = time.monotonic() + 180
        while time.monotonic() < end:
            x = cli('ecs', 'describe-tasks', '--cluster', self.s['cluster'], '--tasks', arn, '--include', 'TAGS',
                    '--query', 'tasks[0].{lastStatus:lastStatus,revision:taskDefinitionArn,tags:tags,' +
                    'code:containers[0].exitCode,reason:stopCode}')
            if x and x['lastStatus'] == 'STOPPED':
                self.own(x['tags'], arn)
                if x['revision'] != revision['arn'] or x['code'] != 0:
                    raise RuntimeError(f"Dependency task failed (exit {x['code']}, ECS stop code {x['reason']})")
                self.save(runtime_dependencies_verified={'task': arn, 'revision': revision['arn'], 'at': self.now})
                print('Project task role read the expected identity secret and table without printing values', flush=True)
                return
            time.sleep(5)
        raise RuntimeError('Timeout: verify the isolated dependency-check task status before starting another')

    def dns_record(self):
        name = HOST + '.'
        protected = json.loads(env('DNS_PROTECTED_RECORDS'))
        if HOST in {n.lower().rstrip('.') for n in protected}:
            raise RuntimeError('Name is protected; no Route 53 change')
        zone = env('ZONE_ID')
        z = cli('route53', 'get-hosted-zone', '--id', zone)['HostedZone']
        if z['Name'] != env('DOMAIN') + '.' or z['Config']['PrivateZone']:
            raise RuntimeError('DNS zone does not match delegated public zone')
        records = cli('route53', 'list-resource-record-sets', '--hosted-zone-id', zone)['ResourceRecordSets']
        same = [r for r in records if r['Name'].lower() == name]
        desired = {'Name': name, 'Type': 'CNAME', 'TTL': 60,
                   'ResourceRecords': [{'Value': self.s['alb_dns'] + '.'}]}
        return same, desired

    def browser_evidence(self, path, revision, public):
        try:
            x = json.loads(path.read_text())
            at = datetime.fromisoformat(x['at'])
            age = datetime.now(timezone.utc) - at
            valid = (
                isinstance(x, dict) and x['origin'] == ORIGIN and x['sha'] == revision['sha']
                and x['revision'] == revision['arn'] and x['publicDns'] is public
                and timedelta(seconds=-10) <= age <= timedelta(hours=1)
                and x['automaticNonAdminGuestBootstrap'] is True
                and x['desktopAndMobileTwoGuestsInSameArena'] is True and x['renderedCanvas'] is True
                and x['desktopInputMovedAuthoritativeTank'] is True and x['uncaughtClientExceptions'] == 0
            )
        except (OSError, ValueError, TypeError, KeyError):
            valid = False
        if not valid:
            raise RuntimeError('Expected recent passing browser-smoke JSON for this origin, revision and DNS mode')
        return x

    def publish_dns(self, evidence):
        if self.s.get('verified', {}).get('mode') != 'production':
            raise RuntimeError('No verified production revision; no DNS change')
        if self.s.get('runtime_dependencies_verified', {}).get('revision') != self.s['verified']['arn']:
            raise RuntimeError('No task-role secret/table read evidence for exact production revision; no DNS change')
        browser = self.browser_evidence(evidence, self.s['verified'], public=False)
        self.check_dependencies()
        s = self.service()
        if s['taskDefinition'] != self.s['verified']['arn'] or self.s['candidate'] != self.s['verified']:
            raise RuntimeError('Production revision changed since pre-DNS smoke')
        self.await_release(self.s['verified'])
        self.running(self.s['verified'])
        same, desired = self.dns_record()
        zone = env('ZONE_ID')
        if same:
            if self.s.get('dns', {}).get('record') != desired or same != [desired]:
                raise RuntimeError('An existing exact DNS name is not in inventory; refusing all writes')
        else:
            if self.s.get('dns'):
                raise RuntimeError('Previously recorded game DNS disappeared; reconcile out-of-band change')
            r = cli('route53', 'change-resource-record-sets', data={'HostedZoneId': zone,
                'ChangeBatch': {'Comment': 'Iron Meridian verified production launch',
                    'Changes': [{'Action': 'CREATE', 'ResourceRecordSet': desired}]}})['ChangeInfo']
            self.save(dns={'zone': zone, 'record': desired, 'change_id': r['Id']},
                      pre_dns_browser={'at': browser['at'], 'revision': browser['revision']})
        cli('route53', 'wait', 'resource-record-sets-changed', '--id', self.s['dns']['change_id'])
        print('Game CNAME is INSYNC; verify the public resolver and a fresh browser', flush=True)

    def running(self, revision):
        arns = cli('ecs', 'list-tasks', '--cluster', self.s['cluster'], '--service-name', self.name,
                   '--desired-status', 'RUNNING')['taskArns']
        if len(arns) != 1:
            raise RuntimeError('Did not find exactly one desired-running task')
        wanted = '{tasks:tasks[].{arn:taskArn,lastStatus:lastStatus,revision:taskDefinitionArn,' \
                 'containers:containers[].{image:image,digest:imageDigest,net:networkInterfaces}}}'
        t = cli('ecs', 'describe-tasks', '--cluster', self.s['cluster'], '--tasks', arns[0], '--query', wanted)['tasks'][0]
        c = t['containers']
        targets = self.target_health()
        if (t['lastStatus'] != 'RUNNING' or t['revision'] != revision['arn'] or len(c) != 1 or
            c[0]['image'] != revision['image'] or c[0]['digest'] != revision['image'].split('@')[1] or
            len(targets) != 1 or targets[0]['TargetHealth']['State'] != 'healthy' or
            targets[0]['Target']['Id'] not in {n.get('privateIpv4Address') for n in c[0]['net']}):
            raise RuntimeError('Running task digest/revision does not match healthy target')
        print(f"Verified running task {t['arn']} digest {c[0]['digest']} target {targets[0]['Target']['Id']}", flush=True)
        return t['arn']

    def smoke(self, revision, public):
        if public and (not self.s.get('dns') or revision['mode'] != 'production'):
            raise RuntimeError('Public smoke requires an owned DNS record and a production revision')
        self.await_release(revision)
        task = self.running(revision)
        dial = HOST if public else self.s['alb_dns']
        if public:
            same, desired = self.dns_record()
            if same != [desired] or self.s['dns']['record'] != desired:
                raise RuntimeError('Game DNS disagrees with deployment inventory')
        log = smoke_endpoint(dial, revision)
        if revision['mode'] == 'production':
            self.save(verified=revision)
        self.save(last_smoke={'task': task, 'revision': revision, 'public_dns': public, 'at': self.now, 'checks': log})

    def accept_release(self, evidence):
        self.check_dependencies()
        s = self.service()
        revision = self.revision(s['taskDefinition'])
        if revision['mode'] != 'production' or revision != self.s.get('candidate'):
            raise RuntimeError('Acceptance requires the active production candidate')
        browser = self.browser_evidence(evidence, revision, public=True)
        if self.s.get('runtime_dependencies_verified', {}).get('revision') != revision['arn']:
            raise RuntimeError('No task-role secret/table read evidence for this production revision')
        history = self.s.get('public_history', [])
        if not history and browser.get('rejoinedAfterTaskReplacement') is not True:
            raise RuntimeError('First public acceptance requires browser rejoin proof from a same-revision replacement drill')
        self.smoke(revision, public=True)
        if not history or history[-1]['revision']['arn'] != revision['arn']:
            history = (history + [{'revision': revision, 'at': self.now, 'browser_at': browser['at']}])[-10:]
        self.save(public_history=history)
        print(f"Accepted production release {revision['sha']} as a known-good rollback candidate", flush=True)

    def rollback(self):
        self.check_dependencies()
        service = self.service()
        # History contains only revisions verified over public DNS, never the probe.
        candidates = [r['revision'] for r in self.s.get('public_history', [])
                      if r['revision']['arn'] != service['taskDefinition']]
        if not candidates:
            raise RuntimeError('No previous known-good public release. Do not roll back to probe.')
        target = self.revision(candidates[-1]['arn'])
        if target['mode'] != 'production':
            raise RuntimeError('Only a verified production revision is eligible for public rollback')
        self.set_task(target, service)
        self.smoke(target, public=True)

    def restart(self):
        self.check_dependencies()
        service = self.service()
        revision = self.revision(service['taskDefinition'])
        old_task = self.running(revision)
        cli('ecs', 'update-service', '--cluster', self.s['cluster'], '--service', self.s['service'],
            '--task-definition', revision['arn'], '--force-new-deployment', '--query', 'service.serviceArn')
        # Don't mistake an eventually consistent description of the old healthy task for recovery.
        for _ in range(5):
            updated = self.service()
            if any(d['status'] == 'PRIMARY' and d['id'] not in {prior['id'] for prior in service['deployments']}
                   for d in updated['deployments']):
                break
            time.sleep(4)
        else:
            raise RuntimeError('ECS did not present a new forced-replacement deployment')
        self.smoke(revision, public=bool(self.s.get('dns')))
        if self.s['last_smoke']['task'] == old_task:
            raise RuntimeError('Old task was not replaced')
        print('Confirmed task replacement; validate app reconnect and player persistence separately', flush=True)

    def monitor(self):
        self.elb_owned(self.s['alb'])
        self.elb_owned(self.s['target'])
        lb = self.s['alb'].split('loadbalancer/', 1)[1]
        target = 'targetgroup/' + self.s['target'].split('targetgroup/', 1)[1]
        aln = 'AWS/ApplicationELB'
        lb_dims = ['LoadBalancer', lb]
        tg_dims = ['TargetGroup', target, *lb_dims]
        ecs_dims = ['ClusterName', self.name, 'ServiceName', self.name]
        def m(ns, metric, dims, stat=None):
            return [ns, metric, *dims] + ([{'stat': stat}] if stat else [])
        def metric(title, metrics, x, y, stat='Average', period=60, annotations=None):
            return {'type': 'metric', 'x': x, 'y': y, 'width': 12, 'height': 6, 'properties': {
                'title': title, 'metrics': metrics, 'region': REGION, 'stat': stat, 'period': period,
                **({'annotations': {'horizontal': annotations}} if annotations else {})}}
        marker = f'Iron Meridian ops; owner inventory product `{PRODUCT}`. '
        baseline = '$36.39/mo at 730 h: 0.25 vCPU / 0.5 GiB Fargate + ALB + 3 public IPv4.'
        body = {'start': '-PT6H', 'periodOverride': 'inherit', 'widgets': [
            {'type': 'text', 'x': 0, 'y': 0, 'width': 24, 'height': 3, 'properties': {'markdown':
                f'# Iron Meridian operations\n{marker}[Public game]({ORIGIN}) · check `/healthz` and `/version` during incidents. '
                f'{baseline} Variable LCU/logs/data/identity and monitoring charges excluded; not an AWS bill.'}},
            metric('Availability: exactly one healthy target', [m(aln, 'HealthyHostCount', tg_dims, 'Minimum'),
                m(aln, 'UnHealthyHostCount', tg_dims, 'Maximum'), m(self.name, 'Healthy', [], 'Minimum')], 0, 3),
            metric('ALB and origin 5xx vs HTTP requests', [m(aln, 'HTTPCode_ELB_5XX_Count', lb_dims),
                m(aln, 'HTTPCode_Target_5XX_Count', lb_dims), m(aln, 'RequestCount', lb_dims)], 12, 3, 'Sum'),
            metric('Engagement: concurrent players, registered players, bots', [m(self.name, n, [])
                for n in ('Players', 'RegisteredPlayers', 'Bots')], 0, 9, 'Maximum'),
            metric('Engagement/flow: joins, kills, rejected upgrades', [m(self.name, n, [])
                for n in ('Joins', 'Kills', 'RejectedUpgrades')], 12, 9, 'Sum'),
            metric('Arena tick duration (ms) and dropped ticks', [m(self.name, 'AverageTickMs', []),
                m(self.name, 'PeakTickMs', [], 'Maximum'), m(self.name, 'DroppedTicks', [], 'Sum')], 0, 15),
            metric('Fargate task utilization (%)', [m('AWS/ECS', n, ecs_dims)
                for n in ('CPUUtilization', 'MemoryUtilization')], 12, 15),
            metric('Progress persistence errors', [m(self.name, 'PersistenceErrors', [])], 0, 21, 'Sum'),
            metric('Transport and logs: data bytes / 5 min', [m(aln, 'ProcessedBytes', lb_dims),
                m(self.name, 'SnapshotBytes', []), m('AWS/Logs', 'IncomingBytes', ['LogGroupName', self.log])],
                12, 21, 'Sum', 300),
            metric('Measured ALB usage and projected variable LCU $/mo', [
                [aln, 'ConsumedLCUs', *lb_dims, {'id': 'lcu', 'stat': 'Average'}],
                [{'expression': 'lcu * 0.008 * 730', 'label': 'Variable $/mo at current rate',
                  'id': 'cost', 'yAxis': 'right'}]], 0, 27, period=300),
        ]}
        def dashboard():
            # GetDashboard isn't granted to this worker. Use the narrow prefix/list read
            # and require an exact recorded ARN + last modification before an update.
            def existing():
                rows = cli('cloudwatch', 'list-dashboards', '--dashboard-name-prefix', self.name)['DashboardEntries']
                return next((r for r in rows if r['DashboardName'] == self.name), None)
            prior = existing()
            if prior and (self.s.get('dashboard') != prior['DashboardArn'] or
                          self.s.get('dashboard_modified') != prior['LastModified']):
                raise RuntimeError('Existing dashboard is not in owned inventory or changed outside this operator')
            result = cli('cloudwatch', 'put-dashboard', '--dashboard-name', self.name, '--dashboard-body', json.dumps(body))
            if result['DashboardValidationMessages']:
                raise RuntimeError('CloudWatch dashboard validation reported messages')
            saved = existing()
            if not saved:
                raise RuntimeError('Dashboard write not confirmed; reconcile before retrying')
            self.save(dashboard=saved['DashboardArn'], dashboard_modified=saved['LastModified'])
        def alarm(suffix, ns, name, dims, stat, threshold, comparison, miss, periods=2, period=60):
            alarm_name = self.name + '-' + suffix
            prior = cli('cloudwatch', 'describe-alarms', '--alarm-names', alarm_name)['MetricAlarms']
            if prior:
                self.own(cli('cloudwatch', 'list-tags-for-resource', '--resource-arn', prior[0]['AlarmArn'])['Tags'], alarm_name)
            cli('cloudwatch', 'put-metric-alarm', data={
                'AlarmName': alarm_name, 'AlarmDescription': 'Iron Meridian: ' + suffix,
                'Namespace': ns, 'MetricName': name, 'Dimensions': [{'Name': k, 'Value': v} for k, v in zip(dims[::2], dims[1::2])],
                'Statistic': stat, 'Period': period, 'EvaluationPeriods': periods, 'Threshold': threshold,
                'ComparisonOperator': comparison, 'TreatMissingData': miss,
                **({'Tags': self.array()} if not prior else {}),
            })
        ge = 'GreaterThanOrEqualToThreshold'
        with ThreadPoolExecutor() as pool:
            dashboard_future = pool.submit(dashboard)
            alarms = [
                ('no-healthy-arena', aln, 'HealthyHostCount', tg_dims, 'Minimum', 1, 'LessThanThreshold', 'breaching'),
                ('elb-5xx', aln, 'HTTPCode_ELB_5XX_Count', lb_dims, 'Sum', 5, ge, 'notBreaching'),
                ('progress-errors', self.name, 'PersistenceErrors', [], 'Sum', 1, ge, 'notBreaching', 1),
                ('tick-lag', self.name, 'AverageTickMs', [], 'Average', 33, ge, 'notBreaching', 3),
                ('lcu-spend', aln, 'ConsumedLCUs', lb_dims, 'Average', 2, ge, 'notBreaching', 3, 300),
            ]
            fs = [pool.submit(alarm, *rule) for rule in alarms]
            failures = []
            successes = []
            for f, name in zip([dashboard_future, *fs], ['dashboard', *(a[0] for a in alarms)]):
                try:
                    f.result()
                    if name != 'dashboard':
                        successes.append(self.name + '-' + name)
                except (AwsError, RuntimeError) as e:
                    failures.append(f'{name}: {e}')
        if successes:
            self.save(alarms=successes)
        if failures:
            raise RuntimeError('\n'.join(failures))

    def report(self, output):
        # Ops-only fallback using owned ECS/ALB and CloudWatch Logs, not billing or a public endpoint.
        def metrics():
            self.own(cli('logs', 'list-tags-log-group', '--log-group-name', self.log)['tags'], self.log)
            start = int((datetime.now(timezone.utc) - timedelta(hours=1)).timestamp() * 1000)
            events = cli('logs', 'filter-log-events', '--log-group-name', self.log,
                         '--start-time', str(start), '--filter-pattern', '{ $.Players = * }')
            keys = ('Players', 'RegisteredPlayers', 'Bots', 'Joins', 'Kills', 'RejectedUpgrades',
                    'AverageTickMs', 'PeakTickMs', 'DroppedTicks', 'SnapshotBytes', 'PersistenceErrors', 'Healthy')
            out = []
            for ev in events['events']:
                try:
                    log = json.loads(ev['message'])
                    if not any(x.get('Namespace') == self.name for x in log['_aws']['CloudWatchMetrics']):
                        continue
                    if not all(type(log.get(k)) in (int, float) for k in keys):
                        continue
                    out.append([datetime.fromtimestamp(ev['timestamp'] / 1000, timezone.utc).strftime('%H:%M:%S'),
                                *(log[k] for k in keys)])
                except (KeyError, TypeError, ValueError):
                    pass
            return ['UTC', *keys], out[-120:]
        with ThreadPoolExecutor() as pool:
            sv = pool.submit(self.service)
            tg = pool.submit(self.target_health)
            logs = pool.submit(metrics)
            service, targets, (titles, rows) = sv.result(), tg.result(), logs.result()
        healthy = sum(x['TargetHealth']['State'] == 'healthy' for x in targets)
        revision = self.revision(service['taskDefinition'])
        public = 'not published'
        if self.s.get('dns'):
            try:
                ctx = ssl.create_default_context()
                roots = subprocess.check_output(
                    ['node', '-e', "process.stdout.write(require('node:tls').rootCertificates.join('\\n'))"], text=True)
                ctx.load_verify_locations(cadata=roots)
                client = http.client.HTTPSConnection(HOST, timeout=8, context=ctx)
                try:
                    client.request('GET', '/healthz')
                    public = f'valid TLS, HTTP {client.getresponse().status}'
                finally:
                    client.close()
            except OSError:
                public = 'DNS, TLS or HTTP connection failed'
        rate = .0225 + .005 * 2 + service['runningCount'] * (.25 * .04048 + .5 * .004445 + .005)
        headings = ''.join(f'<th>{escape(title)}</th>' for title in titles)
        table = ''.join('<tr>' + ''.join(f'<td>{escape(str(v))}</td>' for v in row) + '</tr>' for row in reversed(rows))
        if not table:
            table = f'<tr><td colspan=\"{len(titles)}\">No verified arena telemetry in the last hour (probe or no logs yet).</td></tr>'
        page = f'''<!doctype html><html lang=\"en\"><meta charset=\"utf-8\">
<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\"><title>Iron Meridian ops</title>
<style>body{{background:#111914;color:#edf3ec;font:16px system-ui;margin:2rem}} h1,h2{{color:#dceca5}}
.box{{overflow:auto}}th,td{{padding:.4rem;border-top:1px solid #4d594c;text-align:right;white-space:nowrap}}
code{{overflow-wrap:anywhere}} p{{max-width:85ch}}</style><h1>Iron Meridian ops</h1>
<p>Private snapshot generated <code>{escape(self.now)}</code>. Refresh with the report command.
Not a managed dashboard, alarm delivery, or billing record.</p>
<h2>Availability</h2><p>Public health: {escape(public)}.<br>
ECS: {service['runningCount']} running / {service['desiredCount']} desired · {healthy} healthy ALB target(s).
<br>Active {escape(revision['mode'])} revision <code>{escape(revision['sha'])}</code>.</p>
<h2>Running cost projection</h2><p>Observed active task count, 2 baseline ALB IPv4 addresses and list prices:
<strong>${rate:.5f}/h, ${rate * 730:.2f}/730h</strong>. Excludes metered LCU, logs, data/identity, transfer,
additional public IPs and optional CloudWatch costs. Cost Explorer and LCU metric reads are not granted.</p>
<h2>Engagement and engine health · last 60 minutes</h2>
<div class=\"box\"><table><thead><tr>{headings}</tr></thead><tbody>{table}</tbody></table></div></html>'''
        output.parent.mkdir(parents=True, exist_ok=True)
        fd = os.open(output, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, 'w') as f:
            f.write(page)
        print(f'Report: {output}; {len(rows)} sanitized minute samples; {healthy} healthy targets; {public}', flush=True)

def smoke_endpoint(dial, revision):
    ctx = ssl.create_default_context()
    # The worker's Python CA path can be empty while its Node build has the
    # maintained public root bundle. Add that bundle, not any peer certificates.
    roots = subprocess.check_output(
        ['node', '-e', "process.stdout.write(require('node:tls').rootCertificates.join('\\n'))"], text=True)
    ctx.load_verify_locations(cadata=roots)

    def conn():
        return ctx.wrap_socket(socket.create_connection((dial, 443), timeout=10), server_hostname=HOST)

    def fetch(path, host=HOST, cookie=''):
        with conn() as raw:
            cookie_header = f'Cookie: {cookie}\r\n' if cookie else ''
            raw.sendall(f'GET {path} HTTP/1.1\r\nHost: {host}\r\n{cookie_header}Connection: close\r\n\r\n'.encode('ascii'))
            r = http.client.HTTPResponse(raw)
            r.begin()
            return r.status, r.headers, r.read(192 * 1024)
    status, _, body = fetch('/healthz')
    if status != 200:
        raise RuntimeError(f'/healthz expected 200, got {status}')
    status, _, body = fetch('/version')
    if status != 200:
        raise RuntimeError(f'/version expected 200, got {status}')
    v = json.loads(body)
    expected = revision['sha'] if revision['mode'] == 'production' else 'probe-' + revision['sha']
    if expected not in [v.get(k) for k in ('revision', 'releaseSha', 'release', 'sha', 'version')]:
        raise RuntimeError('/version did not return the exact requested revision')
    prod = revision['mode'] == 'production'
    status, headers, body = fetch('/')
    if prod:
        if status != 200 or 'text/html' not in headers.get('content-type', '') or b'iron meridian' not in body.lower():
            raise RuntimeError('Public entry point did not return Iron Meridian game HTML')
    elif status != 404 or b'NOT THE GAME' not in body:
        raise RuntimeError('Probe is not clearly labeled and closed at the root')
    if fetch('/healthz', host='invalid.example')[0] != 404:
        raise RuntimeError('ALB did not reject an unrelated Host')
    guest = ''
    if prod:
        status, headers, _ = fetch('/api/identity/session')
        if status != 200:
            raise RuntimeError(f'Guest session bootstrap failed with HTTP {status}')
        cookies = SimpleCookie()
        for raw in headers.get_all('Set-Cookie', []):
            cookies.load(raw)
        secure = [m for m in cookies.values() if m['httponly'] and m['secure'] and not m['domain']]
        if not secure:
            raise RuntimeError('Guest bootstrap did not set a Secure, HttpOnly, host-only cookie')
        guest = '; '.join(f'{c.key}={c.coded_value}' for c in secure)
        if fetch('/api/admin', cookie=guest)[0] not in (401, 403):
            raise RuntimeError('Guest could access the protected admin API')

    def ws(origin, cookie=''):
        def send_frame(raw, opcode, data):
            if len(data) > 125:
                raise RuntimeError('Smoke frame too large')
            mask = os.urandom(4)
            raw.sendall(bytes([0x80 | opcode, 0x80 | len(data)]) + mask +
                        bytes(b ^ mask[i % 4] for i, b in enumerate(data)))

        def frame(r):
            head = r.fp.read(2)
            if len(head) != 2 or head[1] & 0x80 or not head[0] & 0x80:
                raise RuntimeError('Unexpected WebSocket frame in smoke')
            length = head[1] & 127
            if length in (126, 127):
                length = int.from_bytes(r.fp.read(2 if length == 126 else 8), 'big')
            if length > 1024 * 1024:
                raise RuntimeError('Oversized frame in smoke')
            data = r.fp.read(length)
            if len(data) != length:
                raise RuntimeError('Incomplete smoke WebSocket frame')
            return head[0] & 15, data

        with conn() as raw:
            key = base64.b64encode(os.urandom(16)).decode('ascii')
            cookie_header = f'Cookie: {cookie}\r\n' if cookie else ''
            origin_header = f'Origin: {origin}\r\n' if origin is not None else ''
            raw.sendall((f'GET /ws HTTP/1.1\r\nHost: {HOST}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n'
                         f'Sec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\n'
                         f'{origin_header}{cookie_header}\r\n').encode('ascii'))
            r = http.client.HTTPResponse(raw)
            r.begin()
            if r.status == 101:
                accept = base64.b64encode(hashlib.sha1((key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').encode('ascii')).digest()).decode()
                if r.headers.get('Sec-WebSocket-Accept') != accept:
                    raise RuntimeError('Bad WebSocket accept header')
                if origin != ORIGIN:
                    raise RuntimeError('Unrelated Origin erroneously selected for upgrade')
                if prod:
                    welcome = None
                    snapshot_seen = False
                    nonce = int.from_bytes(os.urandom(4), 'big')
                    send_frame(raw, 1, json.dumps({'t': 'ping', 'ts': nonce}).encode())
                    pong_seen = False
                    for _ in range(80):
                        opcode, payload = frame(r)
                        if opcode == 9:
                            send_frame(raw, 10, payload)
                        if opcode == 1:
                            m = json.loads(payload)
                            if m.get('t') == 'welcome':
                                welcome = m.get('id')
                            elif m.get('t') == 'snapshot' and welcome:
                                snapshot_seen |= any(t.get('id') == welcome for t in m.get('tanks', []))
                            elif m.get('t') == 'pong':
                                pong_seen |= m.get('ts') == nonce
                            if welcome and snapshot_seen and pong_seen:
                                break
                        if opcode == 8:
                            raise RuntimeError('Guest WebSocket closed before welcome/snapshot/pong')
                    if not (welcome and snapshot_seen and pong_seen):
                        raise RuntimeError('Missing a guest welcome, authoritative own tank snapshot or app pong')
                    send_frame(raw, 8, b'\x03\xe8')
                else:
                    opcode, marked = frame(r)
                    if opcode != 1 or b'NOT THE GAME' not in marked:
                        raise RuntimeError('Expected labeled probe frame through the ALB')
            return r.status

    bad = ws('https://invalid.example')
    good = ws(ORIGIN)
    if bad != 403 or good != 101:
        raise RuntimeError(f'WebSocket verification failed (wrong origin {bad}, expected origin {good})')
    checks = {'tls_sni': HOST, 'health': 200, 'version': expected, 'wrong_host': 404,
              'expected_origin_ws': good, 'wrong_origin_ws': bad,
              'gameplay_transport': 'welcome/snapshot/pong' if prod else 'labeled probe frame'}
    if prod:
        missing_origin = ws(None)
        with_cookie = ws(ORIGIN, cookie=guest)
        if missing_origin != 403 or with_cookie != 101:
            raise RuntimeError(f'Production WebSocket contract failed (missing origin {missing_origin}, '
                               f'guest session cookie {with_cookie})')
        checks.update(guest_cookie='secure/httponly/host-only', guest_admin='denied',
                      anonymous_ws=good, guest_cookie_ws=with_cookie, missing_origin_ws=missing_origin)
    print(json.dumps(checks), flush=True)
    return checks


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--inventory', type=Path, required=True)
    sub = p.add_subparsers(dest='operation', required=True)
    for op in ('provision', 'repository', 'rollback', 'restart', 'monitor', 'verify-runtime', 'provision-work-role'):
        sub.add_parser(op)
    for op in ('publish-dns', 'accept-release'):
        sub.add_parser(op).add_argument('--browser-evidence', type=Path, required=True)
    sm = sub.add_parser('smoke')
    sm.add_argument('--public', action='store_true')
    report = sub.add_parser('report')
    report.add_argument('--output', type=Path, required=True)
    d = sub.add_parser('deploy')
    d.add_argument('--sha', required=True)
    d.add_argument('--mode', choices=['probe', 'production'], required=True)
    d.add_argument('--config', type=Path)
    d.add_argument('--new-revision', action='store_true', help='register changed settings with the same SHA')
    d.add_argument('--use-work-role', action='store_true', help='switch to the verified project ECS work role')
    d.add_argument('--preflight-only', action='store_true', help='prove new work-role access without switching the service')
    args = p.parse_args()
    project = Project(args.inventory)
    if args.operation == 'repository':
        print(project.repository())
        return
    print(f'Caller {project.id["Arn"]}; region {REGION}; resource prefix {project.name}', flush=True)
    if args.operation == 'provision':
        project.foundation()
        project.balancers()
    elif args.operation == 'deploy':
        if (args.mode == 'production') != bool(args.config):
            p.error('Only production deploys require --config')
        if args.use_work_role and args.mode != 'production':
            p.error('Only production deploys use a work role')
        if args.preflight_only and not args.use_work_role:
            p.error('Preflight requires --use-work-role')
        project.deploy(args.sha, args.mode, args.config, args.new_revision, args.use_work_role, args.preflight_only)
    elif args.operation == 'publish-dns':
        project.publish_dns(args.browser_evidence)
    elif args.operation == 'accept-release':
        project.accept_release(args.browser_evidence)
    elif args.operation == 'smoke':
        project.smoke(project.revision(project.s['candidate']['arn']), public=args.public)
    elif args.operation == 'rollback':
        project.rollback()
    elif args.operation == 'restart':
        project.restart()
    elif args.operation == 'monitor':
        project.monitor()
    elif args.operation == 'verify-runtime':
        project.verify_runtime()
    elif args.operation == 'provision-work-role':
        project.provision_work_task_role()
    elif args.operation == 'report':
        project.report(args.output)


if __name__ == '__main__':
    try:
        main()
    except (AwsError, RuntimeError) as exc:
        print(exc, file=sys.stderr)
        raise SystemExit(1) from None
