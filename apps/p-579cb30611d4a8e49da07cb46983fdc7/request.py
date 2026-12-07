"""Sign one board operation with the active AWS credential chain."""
import argparse
import hashlib
import re
import sys
import urllib.error
import urllib.request

from botocore.auth import SigV4Auth
from botocore.awsrequest import AWSRequest
from botocore.session import Session


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('endpoint')
    parser.add_argument('method', choices=['GET', 'POST', 'PATCH'])
    parser.add_argument('path')
    parser.add_argument('body', nargs='?')
    parser.add_argument('--anonymous', action='store_true')
    args = parser.parse_args()
    endpoint = args.endpoint.rstrip('/')
    if not re.fullmatch(r'https://[a-z0-9]+\.lambda-url\.us-east-1\.amazonaws\.com', endpoint):
        parser.error('Expected the project Lambda Function URL in us-east-1')
    if not re.fullmatch(r'/|/issues(?:/[0-9a-f-]{36})?', args.path):
        parser.error('Not a board path')
    data = args.body.encode() if args.body is not None else None
    url = endpoint + args.path
    req = AWSRequest(method=args.method, url=url, data=data,
                     headers={'Content-Type': 'application/json'} if data is not None else {})
    if not args.anonymous:
        credentials = Session().get_credentials()
        if credentials is None:
            parser.error('No AWS credentials available; activate your employee role')
        req.headers['X-Amz-Content-Sha256'] = hashlib.sha256(data or b'').hexdigest()
        SigV4Auth(credentials.get_frozen_credentials(), 'lambda', 'us-east-1').add_auth(req)
    req = req.prepare()
    http_req = urllib.request.Request(req.url, data=data, headers=dict(req.headers), method=req.method)
    try:
        result = urllib.request.build_opener(NoRedirect).open(http_req, timeout=15)
    except urllib.error.HTTPError as exc:
        result = exc
    with result:
        request_id = result.headers.get('x-amzn-requestid', '')
        if not re.fullmatch(r'[0-9a-fA-F-]{36}', request_id):
            request_id = '-'
        print(f'HTTP {result.status} request-id {request_id}', file=sys.stderr)
        sys.stdout.buffer.write(result.read())
        return 0 if 200 <= result.status < 300 else 1


if __name__ == '__main__':
    sys.exit(main())
