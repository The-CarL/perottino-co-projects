#!/usr/bin/env python3
"""Read bounded, scrubbed health/usage evidence from the exact owned service."""
import argparse
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
import json
import math
import re
import sys
import time

sys.dont_write_bytecode = True
from provision import Deployment, aws, check_tags
from release import health, release_record, service, task_ids, task_status

FIELDS = frozenset('uptimeSeconds memoryMiB eventLoopP95Ms humans bots connections capacity tick tickMs tickP95Ms droppedTicks statsErrors joins messages combatKills httpRequests serverErrors'.split())


def log_samples(s, commit, minutes, tasks):
    name = s['logs']
    assert name == '/ecs/' + s['name']
    streams = []
    for task in tasks:
        assert task['arn'].startswith(s['cluster'].replace(':cluster/', ':task/') + '/')
        task_id = task['arn'].rsplit('/', 1)[1]
        assert re.fullmatch('[0-9a-f]{32}', task_id)
        streams.append(f'web/web/{task_id}')
    result = {'count': 0, 'latest': None, 'peak_humans': None, 'peak_tick_p95_ms': None,
              'identity_critical_markers': None, 'identity_dependency_failures': None}
    if not streams:
        return {**result, 'availability': 'no_running_task'}
    app_tags = aws('logs', 'list-tags-log-group', {'logGroupName': name})['tags']
    check_tags([{'Key': k, 'Value': v} for k, v in app_tags.items()], 'logs')
    now = int(time.time() * 1000)
    window = {'logGroupName': name, 'logStreamNames': streams,
              'startTime': now - minutes * 60_000, 'endTime': now, 'limit': 100}
    def read(pattern):
        try:
            return aws('logs', 'filter-log-events', {**window, 'filterPattern': pattern}, query='events[].message')
        except RuntimeError as err:
            if 'ResourceNotFoundException' in str(err) and 'specified log stream does not exist' in str(err):
                return None
            raise
    with ThreadPoolExecutor(max_workers=3) as pool:
        raw = pool.submit(read, '"iron-health"')
        critical = pool.submit(read, '"identity:critical"')
        dependency = pool.submit(read, '"[identity]" "unavailable"')
        records, markers, failures = raw.result(), critical.result(), dependency.result()
        if any(item is None for item in (records, markers, failures)):
            return {**result, 'availability': 'stream_not_ready'}
        rows = []
        for line in records[:100]:
            try:
                sample = json.loads(line)
            except ValueError:
                continue
            if not isinstance(sample, dict) or sample.get('type') != 'iron-health' or sample.get('revision') != commit:
                continue
            rows.append({k: v for k, v in sample.items() if k in FIELDS and type(v) in (int, float) and math.isfinite(v)})
        return {'count': len(rows), 'latest': rows[-1] if rows else None, 'availability': 'queried',
                'peak_humans': max((row['humans'] for row in rows if 'humans' in row), default=None),
                'peak_tick_p95_ms': max((row['tickP95Ms'] for row in rows if 'tickP95Ms' in row), default=None),
                'identity_critical_markers': min(len(markers), 100),
                'identity_dependency_failures': sum(1 for line in failures[:100]
                                                    if re.fullmatch(r'\[identity\] [a-z]+ unavailable: [A-Za-z0-9_.-]+', line))}


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('inventory')
    p.add_argument('--minutes', type=int, default=10, choices=range(1, 31), metavar='1..30')
    args = p.parse_args()
    assert __debug__, 'Ownership checks require standard Python (no -O/PYTHONOPTIMIZE)'
    d = Deployment(args.inventory)
    s = d.state
    svc = service(s)
    assert svc and svc['serviceArn'] == s['service'], 'Recorded service absent'
    arn = svc['taskDefinition']
    r = release_record(d, arn)
    tg, = aws('elbv2', 'describe-tags', {'ResourceArns': [s['targets']]})['TagDescriptions']
    assert tg['ResourceArn'] == s['targets']
    check_tags(tg['Tags'], 'targets')
    with ThreadPoolExecutor(max_workers=3) as pool:
        targets = pool.submit(health, s)
        tasks = task_status(s, task_ids(s))
        active = [task for task in tasks if task['taskDefinitionArn'] == arn and task['status'] == 'RUNNING']
        samples = pool.submit(log_samples, s, r['commit'], args.minutes, active)
        out = {'timestamp': datetime.now(timezone.utc).isoformat(timespec='seconds'), 'window_minutes': args.minutes,
               'source': r['commit'], 'image': r['image'], 'mode': r['mode'], 'task_definition': arn,
               'ecs': {key: svc[key] for key in ('desiredCount', 'runningCount', 'pendingCount')},
               'targets': [target['TargetHealth']['State'] for target in targets.result()],
               'observed_task_digests': [row['containers'][0]['imageDigest'] for row in active if row['containers']],
               'telemetry': samples.result()}
    print(json.dumps(out, indent=2))


if __name__ == '__main__':
    main()
