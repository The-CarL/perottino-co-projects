#!/usr/bin/env python3
"""Stage a reviewed Git revision, replace the sole task, and verify/publicize it.

The operator must possess a release handoff. Keep the record private. Use one
operator at a time; reconcile AWS and employee receipts after uncertain writes.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import time
from datetime import datetime, timezone

from foundation import (BALANCER, BASE, CERT, HOST, LOG_GROUP, NAME, ORIGIN, PRODUCT, REGION, SUFFIX,
                        AwsError, aws, aws_tags, check_tag_map, git, lower_map,
                        provenance, require_context, save, upper_map)

APP = Path(__file__).resolve().parents[1]
BASE_IMAGE = 'public.ecr.aws/docker/library/node@sha256:7d44e1134e45410e9d513b5b0ca605e0d5b2140eee40fcf77e85f3dded87e4ce'
NODE_VERSION = '22.24.0'
RELEASE_BRANCH = 'flux/core'
RELEASE_SHA = '58de27f0f1212cec733f2ef5649380d8a8c8488e'
RELEASE_REVIEW = 'r-3c02ee4c8e6e9e12cf327ace36cd7af5'
REVIEWER = 'e-9464c447856bc9122a55c525'
RELEASE_PR = 29
DNS_STACK = os.environ['PEROTTINO_PROJECT_DNS_STACK_PREFIX'] + SUFFIX
DNS_ZONE = os.environ['PEROTTINO_PROJECT_ZONE_ID']
DNS_ROLE = os.environ['PEROTTINO_PROJECT_DNS_ROLE_ARN']


def timestamp():
    return datetime.now(timezone.utc).isoformat()


def run(*cmd, **kwargs):
    return subprocess.run(cmd, check=True, **kwargs)


def check_record(record):
    account = aws('sts', 'get-caller-identity')['Account']
    wanted = {'account': account, 'region': REGION, 'product': PRODUCT, 'origin': ORIGIN,
              'name': NAME, 'balancerName': BALANCER, 'certificateArn': CERT}
    if any(record.get(k) != v for k, v in wanted.items()):
        raise RuntimeError('Deployment record does not belong to this product and region')


def check_repository(record):
    repo = f'arn:aws:ecr:{REGION}:{record["account"]}:repository/{NAME}'
    if record['repositoryArn'] != repo:
        raise RuntimeError('Mismatched repository ARN')
    check_tag_map(upper_map(aws('ecr', 'list-tags-for-resource', resourceArn=repo)['tags']))
    info, = aws('ecr', 'describe-repositories', repositoryNames=[NAME])['repositories']
    if info['repositoryArn'] != repo or info['imageTagMutability'] != 'IMMUTABLE':
        raise RuntimeError('ECR configuration no longer matches release policy')


def check_alb_destination(record):
    alb_arn = record['albArn']
    tags, = aws('elbv2', 'describe-tags', ResourceArns=[alb_arn])['TagDescriptions']
    check_tag_map(upper_map(tags['Tags']))
    alb, = aws('elbv2', 'describe-load-balancers', LoadBalancerArns=[alb_arn])['LoadBalancers']
    if (alb['DNSName'] != record['albDns'] or alb['VpcId'] != record['vpcId']
        or alb['LoadBalancerName'] != BALANCER or alb['State']['Code'] != 'active'):
        raise RuntimeError('DNS destination is not the expected active Flux Ridge ALB')


def check_rollout_target(record):
    check_alb_destination(record)
    tg_arn = record['targetGroupArn']
    tags, = aws('elbv2', 'describe-tags', ResourceArns=[tg_arn])['TagDescriptions']
    check_tag_map(upper_map(tags['Tags']))
    tg, = aws('elbv2', 'describe-target-groups', TargetGroupArns=[tg_arn])['TargetGroups']
    if (tg['VpcId'] != record['vpcId'] or tg['LoadBalancerArns'] != [record['albArn']]
        or tg['TargetGroupName'] != BALANCER or tg['TargetType'] != 'ip' or tg['Protocol'] != 'HTTP'
        or tg['HealthCheckPath'] != '/healthz' or tg['Port'] != 8080):
        raise RuntimeError('ECS target group does not match the Flux Ridge deployment record')


def release_tags(sha):
    return {**provenance(sha, RELEASE_BRANCH), 'perottino:review-id': RELEASE_REVIEW}


def verify_revision(sha):
    if sha != RELEASE_SHA or git('rev-parse', '--verify', f'refs/remotes/origin/{RELEASE_BRANCH}') != sha:
        raise RuntimeError('The release must match the authorized review SHA and the freshly fetched flux/core tip')
    review = json.loads(run('employee', 'project.review.status', json.dumps({'projectId': PRODUCT, 'commitSha': sha}),
                            capture_output=True, text=True).stdout)
    item = review.get('review') or {}
    if not review.get('current') or any(item.get(k) != v for k, v in {
        'projectId': PRODUCT, 'commitSha': sha, 'prNumber': RELEASE_PR, 'reviewId': RELEASE_REVIEW,
        'reviewerId': REVIEWER, 'decision': 'approve',
    }.items()):
        raise RuntimeError('The exact company review authorization was not verified')
    # A company approval is not a GitHub approval and does not authorize merging to main.
    contract = git('show', f'{sha}:apps/{PRODUCT}/CONTRACT.md')
    if PRODUCT not in contract or ' ' + ORIGIN + '.' not in contract:
        raise RuntimeError('The reviewed application does not match this exact product origin')
    git('cat-file', '-e', f'{sha}:apps/{PRODUCT}/package-lock.json')


def identity(record, handoff, output):
    refs = json.loads(handoff.read_text())
    table_arn, secret_arn = refs['tableArn'], refs['adminSecretArn']
    digest = hashlib.sha256(output.read_bytes()).hexdigest()
    settings = json.loads(run('node', '/app/src/product-outputs.mjs', PRODUCT, ORIGIN, output,
                              capture_output=True, text=True).stdout)['customerAuth']
    for k, path in [('CallbackUrl', '/auth/callback'), ('LogoutUrl', '/')]:
        if settings[k] != ORIGIN + path:
            raise RuntimeError('Verified Cognito redirect does not match the integrated API contract')
    published = json.loads(os.environ.get('PEROTTINO_PROJECT_PRODUCTS', '[]'))
    if published:
        matches = [p for p in published if p.get('id') == PRODUCT and p.get('origin') == ORIGIN]
        if len(matches) != 1 or (matches[0].get('customerAuth') and matches[0]['customerAuth'] != settings):
            raise RuntimeError('Conflicting product auth outputs; reconcile before release')
    account = record['account']
    table_name = os.environ['PEROTTINO_PROJECT_AWS_PREFIX'] + 'flux-identity'
    if table_arn != f'arn:aws:dynamodb:{REGION}:{account}:table/{table_name}':
        raise RuntimeError('Unexpected Flux Ridge table ARN')
    table = aws('dynamodb', 'describe-table', TableName=table_name)['Table']
    if table['TableArn'] != table_arn or table['TableStatus'] != 'ACTIVE':
        raise RuntimeError('Identity table is not ready')
    def check_identity_tags(tags, application):
        tags = upper_map(tags)
        if any(tags.get(k) != v for k, v in BASE.items()) or tags.get('perottino:application') != application:
            raise RuntimeError('Identity resource ownership/application tag mismatch')
    check_identity_tags(aws('dynamodb', 'list-tags-of-resource', ResourceArn=table_arn)['Tags'], 'flux-ridge-runtime')
    secret = aws('secretsmanager', 'describe-secret', SecretId=secret_arn)
    if (not secret_arn.startswith(f'arn:aws:secretsmanager:{REGION}:{account}:secret:')
        or secret['ARN'] != secret_arn or secret.get('DeletedDate')
        or not secret['Name'].startswith(os.environ['PEROTTINO_PROJECT_SECRET_PREFIX'])):
        raise RuntimeError('Admin secret reference does not match the project scope')
    check_identity_tags(secret['Tags'], 'flux-ridge-exec')
    if 'AWSCURRENT' not in [s for stages in secret.get('VersionIdsToStages', {}).values() for s in stages]:
        raise RuntimeError('Admin secret has no current version')
    return table_name, settings, secret_arn, dict(tableArn=table_arn, adminSecretArn=secret_arn, outputSha256=digest)


def image_details(sha):
    try:
        rows = aws('ecr', 'describe-images', repositoryName=NAME, imageIds=[{'imageTag': sha}])['imageDetails']
        return rows[0]
    except AwsError as e:
        if 'ImageNotFoundException' not in str(e):
            raise
        return None


def push_archive(sha, registry, tool_dir, save_expected_digest):
    crane = tool_dir / 'crane'
    node_bin = tool_dir / f'node-v{NODE_VERSION}-linux-x64' / 'bin'
    with tempfile.TemporaryDirectory(prefix='flux-release-') as td:
        tmp = Path(td)
        docker = tmp / 'docker'
        docker.mkdir(mode=0o700)
        env = {'PATH': f'{node_bin}:/usr/local/bin:/usr/bin:/bin', 'HOME': td,
               'DOCKER_CONFIG': str(docker), 'CI': 'true', 'LANG': 'C.UTF-8'}
        if run(crane, 'version', env=env, capture_output=True, text=True).stdout.strip() != '0.20.6':
            raise RuntimeError('Use infra/tools.mjs to install pinned tools')
        if run(node_bin / 'node', '--version', env=env, capture_output=True, text=True).stdout.strip() != f'v{NODE_VERSION}':
            raise RuntimeError('Use infra/tools.mjs to install pinned tools')
        prefix = f'apps/{PRODUCT}'
        with (tmp / 'source.tar').open('wb') as source:
            run('git', '-C', git('rev-parse', '--show-toplevel'), 'archive', '--format=tar', sha, '--', prefix, stdout=source)
        run('tar', '-xf', tmp / 'source.tar', '-C', tmp)
        cwd = tmp / prefix
        run('npm', 'ci', '--no-fund', '--no-audit', cwd=cwd, env=env)
        run('npm', 'test', cwd=cwd, env=env)
        run('npm', 'run', 'build', cwd=cwd, env=env)
        dist = cwd / 'dist'
        if not (dist / 'server.mjs').is_file() or not (dist / 'public/index.html').is_file():
            raise RuntimeError('Bundled server.mjs and public/index.html are required')
        if any(p.is_symlink() or not (p.is_file() or p.is_dir()) for p in dist.rglob('*')):
            raise RuntimeError('Build output contains a non-regular file')
        dist.rename(tmp / 'app')
        layer = tmp / 'app.tar.gz'
        run('tar', '--sort=name', '--owner=1000', '--group=1000', '--numeric-owner', '-czf', layer, '-C', tmp, 'app')
        # Never retain or print the ECR password. Credentials exist only in this temp Docker config.
        with subprocess.Popen(['aws', 'ecr', 'get-login-password', '--region', REGION], stdout=subprocess.PIPE) as p:
            run(crane, 'auth', 'login', registry, '--username', 'AWS', '--password-stdin', stdin=p.stdout, env=env)
            if p.wait():
                raise RuntimeError('ECR login failed')
        image_tag = f'{registry}/{NAME}:{sha}'
        image_tar = tmp / 'image.tar'
        run(crane, 'append', '--platform', 'linux/amd64', '--base', BASE_IMAGE,
            '--new_layer', layer, '--new_tag', image_tag, '--output', image_tar, env=env)
        digest = run(crane, 'digest', '--tarball', image_tar, env=env, capture_output=True, text=True).stdout.strip()
        if not re.fullmatch(r'sha256:[a-f0-9]{64}', digest):
            raise RuntimeError('Could not compute the manifest digest before push')
        save_expected_digest(digest)
        run(crane, 'push', image_tar, image_tag, env=env)
        if image_details(sha)['imageDigest'] != digest:
            raise RuntimeError('Published registry digest did not match ECR record')
        return digest


def stage(path, record, sha, handoff, output, tools):
    verify_revision(sha)
    check_repository(record)
    table, auth, admin, refs = identity(record, handoff, output)
    existing = image_details(sha)
    releases = record.setdefault('releases', {})
    row = releases.setdefault(sha, {})
    if row.get('identityRefs', refs) != refs:
        raise RuntimeError('This release was staged against different identity refs; create a new Git revision')
    row.update(identityRefs=refs, releaseBranch=RELEASE_BRANCH, reviewId=RELEASE_REVIEW, reviewPr=RELEASE_PR)
    registry = f'{record["account"]}.dkr.ecr.{REGION}.amazonaws.com'
    if existing:
        if (row.get('imageDigest') or row.get('expectedImageDigest')) != existing['imageDigest']:
            raise RuntimeError('Registry tag differs from the pre-push recorded manifest digest')
        row['imageDigest'] = existing['imageDigest']
        save(path, record)
    else:
        row['baseImage'] = BASE_IMAGE
        row['buildStartedAt'] = timestamp()
        save(path, record)
        def expect_image(digest):
            row['expectedImageDigest'] = digest
            save(path, record)
        row['imageDigest'] = push_archive(sha, registry, tools, expect_image)
        save(path, record)
    image = f'{registry}/{NAME}@{row["imageDigest"]}'
    if row.get('taskDefinitionArn'):
        verify_definition(record, sha)
        print(row['taskDefinitionArn'])
        return
    if row.get('registrationStartedAt'):
        raise RuntimeError('Previous task registration is unresolved. Reconcile the tagged task revision before retrying.')
    row['registrationStartedAt'] = timestamp()
    save(path, record)
    td = aws('ecs', 'register-task-definition', family=NAME, requiresCompatibilities=['FARGATE'],
             runtimePlatform={'cpuArchitecture': 'X86_64', 'operatingSystemFamily': 'LINUX'},
             cpu='256', memory='512', networkMode='awsvpc',
             executionRoleArn=record['roles']['exec']['roleArn'], taskRoleArn=record['roles']['runtime']['roleArn'],
             containerDefinitions=[{
                 'name': 'web', 'image': image, 'essential': True, 'user': '1000:1000', 'workingDirectory': '/app',
                 'entryPoint': ['node'], 'command': ['/app/server.mjs'],
                 'readonlyRootFilesystem': True, 'stopTimeout': 20,
                 'portMappings': [{'containerPort': 8080, 'protocol': 'tcp'}],
                 'environment': [{'name': k, 'value': v} for k, v in {
                     'NODE_ENV': 'production', 'PORT': '8080', 'HOST': '0.0.0.0', 'RELEASE_SHA': sha,
                     'AWS_REGION': REGION, 'FLUX_IDENTITY_TABLE': table, 'FLUX_CUSTOMER_AUTH': json.dumps(auth),
                 }.items()],
                 'secrets': [{'name': 'FLUX_ADMIN_EMAIL', 'valueFrom': admin}],
                 'logConfiguration': {'logDriver': 'awslogs', 'options': {
                     'awslogs-group': LOG_GROUP, 'awslogs-region': REGION, 'awslogs-stream-prefix': 'app',
                     'mode': 'non-blocking', 'max-buffer-size': '4m',
                 }},
             }], tags=aws_tags(release_tags(sha), lower=True))['taskDefinition']
    row['taskDefinitionArn'] = td['taskDefinitionArn']
    row['stagedAt'] = timestamp()
    save(path, record)
    verify_registered_config(record, sha, td)
    verify_definition(record, sha)
    print(row['taskDefinitionArn'])


def verify_registered_config(record, sha, td):
    # Validate the native registration receipt in memory, not the unscoped
    # DescribeTaskDefinition API, which this worker has no permission to call.
    row = record['releases'][sha]
    c, = td['containerDefinitions']
    env = {e['name']: e['value'] for e in c.get('environment', [])}
    if (td['family'] != NAME or td['status'] != 'ACTIVE' or not c or c['name'] != 'web'
        or not c['image'].endswith('@' + row['imageDigest']) or env.get('RELEASE_SHA') != sha
        or td['executionRoleArn'] != record['roles']['exec']['roleArn']
        or td['taskRoleArn'] != record['roles']['runtime']['roleArn']
        or c['secrets'] != [{'name': 'FLUX_ADMIN_EMAIL', 'valueFrom': row['identityRefs']['adminSecretArn']}]
        or 'FLUX_ADMIN_EMAIL' in env):
        raise RuntimeError('Registration response did not match trusted manifest')


def verify_definition(record, sha):
    row = record['releases'][sha]
    arn = row['taskDefinitionArn']
    prefix = f'arn:aws:ecs:{REGION}:{record["account"]}:task-definition/{NAME}:'
    if not re.fullmatch(re.escape(prefix) + r'[1-9][0-9]*', arn) or not row.get('stagedAt'):
        raise RuntimeError('Task definition ARN does not match the registered release record')
    tags = lower_map(aws('ecs', 'list-tags-for-resource', resourceArn=arn)['tags'])
    check_tag_map(tags)
    if (tags.get('factory:commit') != sha or tags.get('factory:branch') != row['releaseBranch']
        or tags.get('perottino:review-id') != row['reviewId']):
        raise RuntimeError('Task definition provenance does not match the tagged release record')
    # application.ecs verifies the exact task definition before applying a
    # service mutation; wait_for independently proves its running image digest.
    return arn


def service(record, *, allow_propagation=False):
    arn = f'arn:aws:ecs:{REGION}:{record["account"]}:service/{NAME}/{NAME}'
    links = aws('ecs', 'list-services', cluster=NAME)['serviceArns']
    if arn not in links:
        if 'serviceArn' in record and not allow_propagation:
            raise RuntimeError('Recorded service is missing; inspect before any replacement')
        return None
    if record.get('serviceArn') != arn:
        raise RuntimeError('Named service exists outside the deployment record; will not adopt')
    items = aws('ecs', 'describe-services', cluster=NAME, services=[arn], include=['TAGS'])['services']
    if not items and allow_propagation:
        return None
    s, = items
    tags = lower_map(s['tags'])
    # application.ecs applies the mandatory installation tags, not caller-defined tags.
    if any(tags.get(k) != v for k, v in BASE.items()) or s['serviceArn'] != arn or s['clusterArn'] != record['clusterArn']:
        raise RuntimeError('Service or mandatory ownership tags differ from record')
    net = s['networkConfiguration']['awsvpcConfiguration']
    if (set(net['subnets']) != {record['subnetA'], record['subnetB']} or net['securityGroups'] != [record['taskSg']]
        or net['assignPublicIp'] != 'ENABLED' or len(s['loadBalancers']) != 1
        or s['loadBalancers'][0].get('targetGroupArn') != record['targetGroupArn']
        or s['loadBalancers'][0].get('containerName') != 'web' or s['loadBalancers'][0].get('containerPort') != 8080):
        raise RuntimeError('Service placement drifts from the recorded isolated network')
    return s


def wait_for(record, arn, desired, sha):
    deadline = time.monotonic() + 360
    while time.monotonic() < deadline:
        s = service(record, allow_propagation=True)
        targets = aws('elbv2', 'describe-target-health', TargetGroupArn=record['targetGroupArn'])['TargetHealthDescriptions']
        if (s and s['taskDefinition'] == arn and s['desiredCount'] == desired and s['runningCount'] == desired
            and s['pendingCount'] == 0 and len(s['deployments']) == 1 and len(targets) == desired):
            if not desired:
                draining = record.get('drainingTaskArns', [])
                if not draining:
                    return
                states = aws('ecs', 'describe-tasks', cluster=NAME, tasks=draining)['tasks']
                if {t['taskArn'] for t in states if t['lastStatus'] == 'STOPPED'} == set(draining):
                    return
                time.sleep(3)
                continue
            target, = targets
            if target['TargetHealth']['State'] == 'healthy':
                ids = aws('ecs', 'list-tasks', cluster=NAME, serviceName=NAME, desiredStatus='RUNNING')['taskArns']
                tasks = aws('ecs', 'describe-tasks', cluster=NAME, tasks=ids)['tasks'] if ids else []
                if len(tasks) == 1:
                    task, = tasks
                    c = next(v for v in task['containers'] if v['name'] == 'web')
                    eni_ips = {d['value'] for a in task['attachments'] for d in a['details'] if d['name'] == 'privateIPv4Address'}
                    if (task['taskDefinitionArn'] == arn and task['lastStatus'] == 'RUNNING'
                        and c['imageDigest'] == record['releases'][sha]['imageDigest'] and target['Target']['Id'] in eni_ips
                        and target['Target']['Port'] == 8080):
                        return task['taskArn']
        time.sleep(6)
    raise RuntimeError(f'Timeout waiting for {desired} healthy task(s). Inspect describe-services events, stopped task reasons, and target health before retrying.')


def ecs_change(path, record, arn, sha, count, operation):
    args = {'operation': operation, 'cluster': NAME, 'service': NAME, 'taskDefinitionArn': arn,
            'subnets': [record['subnetA'], record['subnetB']], 'securityGroups': [record['taskSg']], 'desiredCount': count,
            'targetGroupArn': record['targetGroupArn'], 'containerName': 'web', 'containerPort': 8080}
    if operation == 'create':
        args.update(commit=sha, branch=RELEASE_BRANCH, author=git('show', '-s', '--format=%an', sha))
    if record.get('pendingEcsRequest'):
        raise RuntimeError('Previous ECS request is unresolved; reconcile the exact receipt and service first')
    record['pendingEcsRequest'] = {'submittedAt': timestamp(), **args}
    save(path, record)
    proc = subprocess.run(['employee', 'application.ecs', '-'], input=json.dumps(args), text=True, capture_output=True)
    if proc.returncode:
        raise RuntimeError('ECS request did not return successfully: ' + (proc.stderr.strip() or proc.stdout.strip())[:800])
    result = json.loads(proc.stdout)
    record['pendingEcsRequest']['receipt'] = result
    save(path, record)
    print(json.dumps(result), flush=True)
    if result.get('state') not in ('submitted', 'ready'):
        raise RuntimeError('Uncertain ECS request; inspect receipt and service before attempting another write')
    arn = f'arn:aws:ecs:{REGION}:{record["account"]}:service/{NAME}/{NAME}'
    if result.get('serviceArn', arn) != arn:
        raise RuntimeError('Unexpected service ARN in ECS receipt')
    if operation == 'create':
        record['serviceArn'] = arn
    record['lastEcsRequest'] = record.pop('pendingEcsRequest')
    save(path, record)


def rollout(path, record, sha, *, restart=False):
    verify_revision(sha)
    check_rollout_target(record)
    arn = verify_definition(record, sha)
    s = service(record)
    if not s:
        if restart:
            raise RuntimeError('Cannot restart an absent service')
        ecs_change(path, record, arn, sha, 1, 'create')
    else:
        old_arn = s['taskDefinition']
        previous_matches = [h for h, r in record['releases'].items() if r.get('taskDefinitionArn') == old_arn]
        if len(previous_matches) != 1 or s['desiredCount'] not in (0, 1):
            raise RuntimeError('Unexpected deployed revision/count; refusing to change the service')
        previous_sha, = previous_matches
        if restart and old_arn != arn:
            raise RuntimeError('Restart must use the current deployed SHA')
        replacement = old_arn != arn or restart
        if old_arn != arn:
            verify_definition(record, previous_sha)
        if s['desiredCount'] and replacement:
            exiting = set(aws('ecs', 'list-tasks', cluster=NAME, serviceName=NAME, desiredStatus='RUNNING')['taskArns'])
            known = record['releases'][previous_sha].get('lastHealthyTaskArn')
            if known:
                exiting.add(known)
            if len(exiting) < s['runningCount']:
                raise RuntimeError('Could not identify the old task(s) before draining')
            record['drainingTaskArns'] = sorted(exiting)
            save(path, record)
            ecs_change(path, record, old_arn, previous_sha, 0, 'update')
        if replacement or not s['desiredCount']:
            wait_for(record, old_arn, 0, previous_sha)
            record.pop('drainingTaskArns', None)
            ecs_change(path, record, arn, sha, 1, 'update')
    verify(path, record, sha)


def verify(path, record, sha):
    arn = verify_definition(record, sha)
    task = wait_for(record, arn, 1, sha)
    run('node', APP / 'infra/https-check.mjs', sha, record['albDns'])
    verified_at = timestamp()
    record['releases'][sha].update(lastHealthyTaskArn=task, lastHealthyAt=verified_at)
    record.update(lastHealthySha=sha, lastHealthyTaskArn=task, lastHealthyAt=verified_at)
    save(path, record)
    print(f'Healthy for {sha}: {task} (TLS check routed to the recorded ALB).')


def describe_dns():
    try:
        return aws('cloudformation', 'describe-stacks', StackName=DNS_STACK)['Stacks'][0]
    except AwsError as e:
        if 'ValidationError' in str(e) and 'does not exist' in str(e):
            return None
        raise


def wss_check(sha, tools, alb=None):
    smoke = tools / 'smoke' / 'wss-check.mjs'
    shutil.copyfile(APP / 'infra/wss-check.mjs', smoke)
    node = tools / f'node-v{NODE_VERSION}-linux-x64' / 'bin/node'
    env = {'PATH': '/usr/local/bin:/usr/bin:/bin', 'LANG': 'C.UTF-8'}
    run(node, smoke, sha, *((alb,) if alb else ()), env=env)


def publish(path, record, sha, tools):
    verify_revision(sha)
    check_alb_destination(record)
    verify(path, record, sha)
    wss_check(sha, tools, record['albDns'])
    existing = describe_dns()
    if existing:
        if (existing['StackId'] != record.get('dnsStackId') or existing['RoleARN'] != DNS_ROLE
            or existing['StackStatus'] not in ('CREATE_COMPLETE', 'UPDATE_COMPLETE')):
            raise RuntimeError('Named DNS stack exists or is unhealthy; do not adopt or overwrite it')
        check_tag_map(upper_map(existing['Tags']))
        return
    if record.get('dnsStackId'):
        raise RuntimeError('Recorded DNS stack is missing; investigate before recreating')
    run('node', APP / 'infra/https-check.mjs', 'check-unused')
    body = {'AWSTemplateFormatVersion': '2010-09-09', 'Resources': {
        'GameCname': {'Type': 'AWS::Route53::RecordSet', 'Properties': {
            'HostedZoneId': DNS_ZONE, 'Name': HOST + '.', 'Type': 'CNAME', 'TTL': '60',
            'ResourceRecords': [record['albDns'] + '.'],
        }},
    }}
    record['dnsRequestAt'] = timestamp()
    save(path, record)
    stack = aws('cloudformation', 'create-stack', StackName=DNS_STACK, RoleARN=DNS_ROLE,
                ResourceTypes=['AWS::Route53::RecordSet'], TemplateBody=json.dumps(body),
                Tags=aws_tags(release_tags(sha)))
    record['dnsStackId'] = stack['StackId']
    record['dnsDestination'] = record['albDns']
    save(path, record)
    run('aws', 'cloudformation', 'wait', 'stack-create-complete', '--region', REGION, '--stack-name', stack['StackId'])
    check_tag_map(upper_map(describe_dns()['Tags']))
    print(f'Owned CNAME stack published; verify public (unforced) DNS, TLS and gameplay at {ORIGIN}.')


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('operation', choices=['stage', 'rollout', 'verify', 'publish', 'wss'])
    p.add_argument('record', type=Path)
    p.add_argument('sha')
    p.add_argument('--refs', type=Path, help='Verified private JSON containing tableArn and adminSecretArn, not secret values')
    p.add_argument('--auth-output', type=Path, help='Verified single public product output JSON')
    p.add_argument('--tools', type=Path, help='Private directory provisioned by tools.mjs')
    p.add_argument('--restart', action='store_true', help='rollout only: intentionally restart the exact deployed revision with a visible drain')
    args = p.parse_args()
    if args.restart and args.operation != 'rollout':
        p.error('--restart is valid with rollout only')
    require_context()
    record = json.loads(args.record.read_text())
    check_record(record)
    if args.operation == 'stage':
        if not all([args.refs, args.auth_output, args.tools]):
            p.error('stage requires --refs, --auth-output and --tools')
        stage(args.record, record, args.sha, args.refs, args.auth_output, args.tools.resolve())
    elif args.operation == 'rollout':
        rollout(args.record, record, args.sha, restart=args.restart)
    elif args.operation == 'verify':
        verify(args.record, record, args.sha)
    else:
        if not args.tools:
            p.error(f'{args.operation} requires --tools')
        tools = args.tools.resolve()
        if args.operation == 'publish':
            publish(args.record, record, args.sha, tools)
        else:
            wss_check(args.sha, tools)


if __name__ == '__main__':
    try:
        main()
    except (RuntimeError, subprocess.CalledProcessError) as e:
        raise SystemExit(str(e)) from None
