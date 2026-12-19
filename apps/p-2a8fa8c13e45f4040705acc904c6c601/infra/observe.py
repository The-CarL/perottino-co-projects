#!/usr/bin/env python3
"""Read bounded, scrubbed health/usage evidence from the exact owned service."""
import argparse
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
import json
import math
import sys
import time

sys.dont_write_bytecode = True
from provision import Deployment, aws, check_tags
from release import health, release_record, service, task_ids, task_status

FIELDS = frozenset('uptimeSeconds memoryMiB eventLoopP95Ms humans bots connections capacity tick tickMs tickP95Ms droppedTicks statsErrors joins messages combatKills httpRequests serverErrors'.split())


def log_samples(s, commit, minutes):
    name = s['logs']
    assert name == '/ecs/' + s['name']
    app_tags = aws('logs', 'list-tags-log-group', {'logGroupName': name})['tags']
    check_tags([{'Key': k, 'Value': v} for k, v in app_tags.items()], 'logs')
    now = int(time.time() * 1000)
    window = {'logGroupName': name, 'startTime': now - minutes * 60_000, 'endTime': now, 'limit': 100}
    def read(pattern):
        return aws('logs', 'filter-log-events', {**window, 'filterPattern': pattern}, query='events[].message')
    with ThreadPoolExecutor(max_workers=2) as pool:
        raw = pool.submit(read, '"iron-health"')
        critical = pool.submit(read, '"identity:critical"')
        rows = []
        for line in raw.result()[:100]:
            try:
                sample = json.loads(line)
            except ValueError:
                continue
            if not isinstance(sample, dict) or sample.get('type') != 'iron-health' or sample.get('revision') != commit:
                continue
            rows.append({k: v for k, v in sample.items() if k in FIELDS and type(v) in (int, float) and math.isfinite(v)})
        return {'count': len(rows), 'latest': rows[-1] if rows else None,
                'peak_humans': max((row['humans'] for row in rows if 'humans' in row), default=None),
                'peak_tick_p95_ms': max((row['tickP95Ms'] for row in rows if 'tickP95Ms' in row), default=None),
                'identity_critical_markers': min(len(critical.result()), 100)}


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
        samples = pool.submit(log_samples, s, r['commit'], args.minutes)
        tasks = pool.submit(lambda: task_status(s, task_ids(s)))
        out = {'timestamp': datetime.now(timezone.utc).isoformat(timespec='seconds'), 'window_minutes': args.minutes,
               'source': r['commit'], 'image': r['image'], 'mode': r['mode'], 'task_definition': arn,
               'ecs': {key: svc[key] for key in ('desiredCount', 'runningCount', 'pendingCount')},
               'targets': [target['TargetHealth']['State'] for target in targets.result()],
               'observed_task_digests': [row['containers'][0]['imageDigest'] for row in tasks.result() if row['containers']],
               'telemetry': samples.result()}
    print(json.dumps(out, indent=2))


if __name__ == '__main__':
    main()
