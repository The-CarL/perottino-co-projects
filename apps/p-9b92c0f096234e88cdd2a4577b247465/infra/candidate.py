#!/usr/bin/env python3
"""Temporary exact-revision browser lane. Never writes public DNS."""
import argparse
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
from pathlib import Path
import re
import sys

from ironops import AwsError, Project, cli, tagmap


SHARED = ('vpc', 'subnet_1', 'subnet_2', 'ecr', 'cluster', 'log_group', 'work_task_role',
          'identity_binding', 'use_work_task_role', 'candidate_settings_sha256')
LANE_ONLY = ('alb_sg', 'task_sg', 'alb', 'target', 'listener', 'host_rule', 'service')


def verify_separation(prod, qa):
    if qa.p.resolve() == prod.p.resolve() or qa.name == prod.name or qa.balancer == prod.balancer:
        raise RuntimeError('Temporary QA lane requires separate inventory and resource names')
    if ('dns' in qa.s or any(qa.s.get(k) and qa.s[k] == prod.s.get(k) for k in LANE_ONLY)
            or any(k in qa.s and qa.s[k] != prod.s.get(k) for k in SHARED)):
        raise RuntimeError('QA lane points outside its allowed project dependencies')


def lane_own(qa, tags, label):
    qa.own(tags, label)
    if any(tagmap(tags).get(k) != v for k, v in qa.lane.items()):
        raise RuntimeError(f'Resource not tagged as temporary QA lane: {label}')


def provision_edge(prod, qa):
    def sg(key, label):
        name = qa.name + '-' + label
        if key not in qa.s:
            matches = cli('ec2', 'describe-security-groups', '--filters',
                          'Name=vpc-id,Values=' + qa.s['vpc'], 'Name=group-name,Values=' + name)['SecurityGroups']
            if matches:
                raise RuntimeError(f'Security group {name} already exists without QA inventory')
            x = cli('ec2', 'create-security-group', data={
                'VpcId': qa.s['vpc'], 'GroupName': name, 'Description': 'Temporary Iron Meridian QA ' + label,
                'TagSpecifications': qa.ec2tags('security-group', label)})
            qa.save(**{key: x['GroupId']})
        row = cli('ec2', 'describe-security-groups', '--group-ids', qa.s[key])['SecurityGroups'][0]
        lane_own(qa, row['Tags'], qa.s[key])
        if row['GroupName'] != name or row['VpcId'] != qa.s['vpc']:
            raise RuntimeError('QA security group name or VPC mismatch')

    verify_separation(prod, qa)
    for k in ('alb', 'target', 'listener', 'host_rule'):
        if k in qa.s:
            tags = cli('elbv2', 'describe-tags', '--resource-arns', qa.s[k])['TagDescriptions'][0]['Tags']
            lane_own(qa, tags, qa.s[k])
    with ThreadPoolExecutor(2) as p:
        jobs = [p.submit(sg, 'alb_sg', 'alb'), p.submit(sg, 'task_sg', 'task')]
        for j in jobs:
            j.result()
    qa.security_rules()
    qa.balancers()


def baseline(prod, sha):
    s = prod.service()
    r = prod.revision(s['taskDefinition'], expected_task_role=prod.verify_work_task_role())
    if (not prod.s.get('dns') or not prod.s.get('public_history') or r['sha'] != sha
            or r != prod.s['public_history'][-1]['revision'] or r != prod.s.get('candidate')):
        raise RuntimeError('Expected the known-good public baseline; reconcile before any rollout')
    same, desired = prod.dns_record()
    if same != [desired] or prod.s['dns']['record'] != desired:
        raise RuntimeError('Owned canonical DNS changed outside inventory')
    return s, r


def stage(prod, qa, args):
    if qa.s.get('retired_at'):
        raise RuntimeError('This QA inventory was retired; use a new private inventory')
    pub, old = baseline(prod, args.baseline)
    # Verify all shared dependencies for ownership before making stage resources.
    prod.check_dependencies()
    prod.running(old)
    for k in SHARED:
        if k not in prod.s:
            raise RuntimeError(f'Public inventory lacks verified shared dependency: {k}')
    qa.save(**{k: prod.s[k] for k in SHARED})
    config = json.loads(args.config.read_text())
    fingerprint = hashlib.sha256(json.dumps(config, sort_keys=True).encode()).hexdigest()
    if fingerprint != prod.s['candidate_settings_sha256']:
        raise RuntimeError('Runtime config differs from the accepted baseline; refuse the QA lane')
    prod.validate_config(config)
    role = prod.verify_work_task_role()
    prepared = qa.s.get('prepared')
    if prepared and prepared != prod.revision(prepared['arn'], expected_task_role=role):
        raise RuntimeError('Prepared candidate no longer matches inventory')
    if prepared and prepared['sha'] != args.sha:
        raise RuntimeError('This QA lane holds a different candidate; retire it before changing releases')
    with ThreadPoolExecutor(1) as p:
        edge = p.submit(provision_edge, prod, qa)
        try:
            if not prepared:
                prepared = prod.register(args.sha, 'production', config, role)
                qa.save(prepared=prepared)
            if qa.s.get('runtime_dependencies_verified', {}).get('revision') != prepared['arn']:
                if qa.s.get('runtime_dependency_attempt', {}).get('revision') == prepared['arn']:
                    raise RuntimeError('Previous candidate dependency attempt not confirmed; reconcile before retry')
                # One-shot task, no arena/listener and no target registration or service mutation.
                qa.verify_runtime_for(pub, prepared)
        finally:
            edge.result()
    qa.check_dependencies()
    service = qa.service(absent=True)
    if service:
        lane_own(qa, service['tags'], qa.s['service'])
    qa.set_task(prepared, service)
    qa.smoke(prepared, public=False)
    print(f"QA endpoint (browser-only DNS override): {qa.s['alb_dns']}", flush=True)


def promote(prod, qa, args):
    public, old = baseline(prod, args.baseline)
    can = qa.s.get('candidate')
    if (not can or can['sha'] != args.sha or can != qa.s.get('verified') or can != qa.s.get('prepared')
            or qa.s.get('runtime_dependencies_verified', {}).get('revision') != can['arn']):
        raise RuntimeError('QA lane lacks exact candidate, wire or runtime-role evidence')
    prod.browser_evidence(args.browser_evidence, can, public=False)
    with ThreadPoolExecutor(2) as p:
        cs = [p.submit(q.check_dependencies) for q in (prod, qa)]
        for c in cs:
            c.result()
    stage_service = qa.service()
    lane_own(qa, stage_service['tags'], qa.s['service'])
    if stage_service['taskDefinition'] != can['arn']:
        raise RuntimeError('QA service changed before rollout')
    qa.running(can)
    prod.running(old)
    print(f"Updating the owned public service once: {old['arn']} -> {can['arn']}", flush=True)
    qa.save(rollback_baseline={'revision': old, 'runtime_dependencies_verified': prod.s['runtime_dependencies_verified']})
    prod.set_task(can, public)
    prod.save(runtime_dependencies_verified=qa.s['runtime_dependencies_verified'])
    prod.smoke(can, public=True)


def retire(prod, qa, _args):
    verify_separation(prod, qa)
    if not qa.s:
        raise RuntimeError('No temporary QA inventory; refuse teardown')

    def missing(action, token):
        try:
            return action()
        except AwsError as err:
            if token not in str(err):
                raise
            return None

    if qa.s.get('service'):
        row = cli('ecs', 'describe-services', '--cluster', qa.s['cluster'],
                  '--services', qa.s['service'], '--include', 'TAGS')['services']
        if row and row[0]['status'] != 'INACTIVE':
            s = row[0]
            lane_own(qa, s['tags'], qa.s['service'])
            if (s['serviceArn'] != qa.s['service'] or s['clusterArn'] != qa.s['cluster']
                    or s['serviceName'] != qa.name or s['loadBalancers'] != [qa.service_lb()]):
                raise RuntimeError('QA retirement service attachment differs from inventory')
            if s['desiredCount']:
                cli('ecs', 'update-service', '--cluster', qa.s['cluster'], '--service', qa.s['service'],
                    '--desired-count', '0', '--query', 'service.serviceArn')
            cli('ecs', 'wait', 'services-stable', '--cluster', qa.s['cluster'], '--services', qa.s['service'])
            s = cli('ecs', 'describe-services', '--cluster', qa.s['cluster'], '--services', qa.s['service'],
                    '--query', 'services[0].{d:desiredCount,r:runningCount,p:pendingCount}')
            if s != {'d': 0, 'r': 0, 'p': 0}:
                raise RuntimeError('QA service not fully drained; do not delete dependencies')
            cli('ecs', 'delete-service', '--cluster', qa.s['cluster'], '--service', qa.s['service'],
                '--query', 'service.serviceArn')

    if qa.s.get('alb'):
        arn = qa.s['alb']
        alb = missing(lambda: cli('elbv2', 'describe-load-balancers', '--load-balancer-arns', arn),
                      'LoadBalancerNotFound')
        if alb:
            a = alb['LoadBalancers'][0]
            if (a['LoadBalancerName'] != qa.balancer or a['VpcId'] != qa.s['vpc']
                    or a['SecurityGroups'] != [qa.s['alb_sg']]):
                raise RuntimeError('QA ALB attachment differs from inventory')
            lane_own(qa, cli('elbv2', 'describe-tags', '--resource-arns', arn)['TagDescriptions'][0]['Tags'], arn)
            for listener in cli('elbv2', 'describe-listeners', '--load-balancer-arn', arn)['Listeners']:
                l = listener['ListenerArn']
                if l != qa.s.get('listener'):
                    raise RuntimeError('QA ALB holds an unrecorded listener')
                lane_own(qa, cli('elbv2', 'describe-tags', '--resource-arns', l)['TagDescriptions'][0]['Tags'], l)
                for rule in cli('elbv2', 'describe-rules', '--listener-arn', l)['Rules']:
                    if not rule['IsDefault']:
                        if rule['RuleArn'] != qa.s.get('host_rule') or rule['Actions'][0].get('TargetGroupArn') != qa.s['target']:
                            raise RuntimeError('QA listener holds an unrecorded route')
                        lane_own(qa, cli('elbv2', 'describe-tags', '--resource-arns', rule['RuleArn'])['TagDescriptions'][0]['Tags'],
                                 rule['RuleArn'])
            cli('elbv2', 'delete-load-balancer', '--load-balancer-arn', arn)
            cli('elbv2', 'wait', 'load-balancers-deleted', '--load-balancer-arns', arn)
    if qa.s.get('target'):
        arn = qa.s['target']
        t = missing(lambda: cli('elbv2', 'describe-target-groups', '--target-group-arns', arn), 'TargetGroupNotFound')
        if t:
            row = t['TargetGroups'][0]
            if row['TargetGroupName'] != qa.balancer or row['VpcId'] != qa.s['vpc'] or row['LoadBalancerArns']:
                raise RuntimeError('QA target does not match retired ALB')
            lane_own(qa, cli('elbv2', 'describe-tags', '--resource-arns', arn)['TagDescriptions'][0]['Tags'], arn)
            if qa.target_health():
                raise RuntimeError('QA target group still holds targets')
            cli('elbv2', 'delete-target-group', '--target-group-arn', arn)

    groups = []
    for key in ('alb_sg', 'task_sg'):
        if key not in qa.s:
            continue
        group = qa.s[key]
        found = cli('ec2', 'describe-security-groups', '--filters', 'Name=group-id,Values=' + group)['SecurityGroups']
        if not found:
            continue
        g = found[0]
        lane_own(qa, g['Tags'], group)
        if g['VpcId'] != qa.s['vpc'] or g['GroupName'] != qa.name + '-' + key.split('_')[0]:
            raise RuntimeError('QA security group differs from inventory')
        rules = cli('ec2', 'describe-security-group-rules', '--filters',
                    'Name=group-id,Values=' + group)['SecurityGroupRules']
        for rule in rules:
            ref = rule.get('ReferencedGroupInfo', {}).get('GroupId')
            if ref and ref not in (qa.s.get('task_sg'), qa.s.get('alb_sg')):
                raise RuntimeError('QA security group references unrelated traffic')
            if ref:
                lane_own(qa, rule['Tags'], rule['SecurityGroupRuleId'])
                cli('ec2', 'revoke-security-group-' + ('egress' if rule['IsEgress'] else 'ingress'),
                    '--group-id', group, '--security-group-rule-ids', rule['SecurityGroupRuleId'])
        groups.append(group)
    for group in groups:
        cli('ec2', 'delete-security-group', '--group-id', group)
    qa.save(retired_at=qa.now)
    print('Temporary QA service, ALB, target and security groups retired; shared dependencies unchanged', flush=True)


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--prod', type=Path, required=True)
    p.add_argument('--qa', type=Path, required=True)
    ops = p.add_subparsers(dest='op', required=True)
    for op, required in (('stage', '--config'), ('promote', '--browser-evidence')):
        q = ops.add_parser(op)
        q.add_argument('--sha', required=True)
        q.add_argument('--baseline', required=True)
        q.add_argument(required, type=Path, required=True)
    ops.add_parser('retire')
    a = p.parse_args()
    if a.op != 'retire' and (
            not all(re.fullmatch(r'[a-f0-9]{40}', x) for x in (a.sha, a.baseline)) or a.sha == a.baseline):
        p.error('Use different full candidate and baseline release SHAs')
    prod = Project(a.prod)
    qa = Project(a.qa, qa=True)
    verify_separation(prod, qa)
    print(f"Caller {prod.id['Arn']}; temporary stage service {qa.name}", flush=True)
    {'stage': stage, 'promote': promote, 'retire': retire}[a.op](prod, qa, a)


if __name__ == '__main__':
    try:
        main()
    except RuntimeError as e:
        print(e, file=sys.stderr)
        raise SystemExit(1) from None
