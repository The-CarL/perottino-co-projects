"""Verify the deployed board, printing only sanitized acceptance results."""
import argparse
import json
from pathlib import Path
import re
import subprocess
import sys


def verify(call, revision):
    def check(method, path, expected, body=None, anonymous=False):
        code, result = call(method, path, body, anonymous)
        if code not in expected:
            raise ValueError(f'{method} {"unsigned" if anonymous else "signed"}: expected {expected}, got {code}')
        return code, result

    denied = (401, 403)
    ui_denial, _ = check('GET', '/', denied, anonymous=True)
    post_denial, _ = check('POST', '/issues', denied, {'title': 'Synthetic denied check'}, True)
    _, ui = check('GET', '/', (200,))
    if f'crew-95a7115d · Revision <code>{revision}</code>'.encode() not in ui:
        raise ValueError('Signed UI missing the crew marker or expected revision')
    _, created = check('POST', '/issues', (201,), {'title': 'Synthetic verification'})
    issue = json.loads(created)
    key = issue.get('id')
    if issue.get('status') != 'Open' or not isinstance(key, str) or not re.fullmatch(
        r'[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}', key
    ):
        raise ValueError('Create did not return an Open issue and a valid ID')
    path = f'/issues/{key}'
    get_denial, _ = check('GET', path, denied, anonymous=True)
    patch_denial, _ = check('PATCH', path, denied, {'status': 'Done'}, True)
    _, before = check('GET', path, (200,))
    if json.loads(before).get('status') != 'Open':
        raise ValueError('Issue was not Open before the signed move')
    check('PATCH', path, (200,), {'status': 'In Progress'})
    _, fresh = check('GET', path, (200,))
    saved = json.loads(fresh)
    if saved.get('id') != key or saved.get('status') != 'In Progress':
        raise ValueError('Fresh signed GET did not confirm the moved issue')
    return (ui_denial, post_denial, get_denial, patch_denial)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('endpoint')
    parser.add_argument('revision', help='Expected deployed Git SHA')
    args = parser.parse_args()
    if not re.fullmatch(r'[0-9a-f]{40}', args.revision):
        parser.error('Expected a 40-character Git SHA')

    def call(method, path, body, anonymous):
        command = [sys.executable, '-B', str(Path(__file__).with_name('request.py')),
                   args.endpoint, method, path]
        if body is not None:
            command.append(json.dumps(body))
        if anonymous:
            command.append('--anonymous')
        proc = subprocess.run(command, capture_output=True, timeout=35)
        status = re.fullmatch(rb'HTTP ([1-5][0-9]{2}) request-id ([0-9a-fA-F-]+)\n', proc.stderr)
        if not status:
            raise ValueError(f'{method} request did not return an HTTP status; check endpoint, botocore, and role credentials')
        print(f'{method} {"unsigned" if anonymous else "signed"}: '
              f'HTTP {status[1].decode()}, request-id {status[2].decode()}')
        return int(status[1]), proc.stdout

    try:
        denials = verify(call, args.revision)
    except (json.JSONDecodeError, UnicodeError, AttributeError, subprocess.TimeoutExpired):
        parser.exit(1, 'Board smoke check failed: invalid response or timeout\n')
    except ValueError as exc:
        parser.exit(1, f'Board smoke check failed: {exc}\n')
    print('Unsigned UI/create/read/move HTTP:', *denials)
    print(f'Signed UI HTTP 200: crew-95a7115d, revision {args.revision}')
    print('Signed create HTTP 201: Open; move HTTP 200; fresh read HTTP 200: In Progress')


if __name__ == '__main__':
    main()
