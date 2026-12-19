#!/usr/bin/env python3
"""Guest-path TLS/WSS acceptance test, optionally with direct ALB resolution before DNS."""
import argparse
import base64
from functools import cache
import hashlib
import http.client
import json
import os
import re
import secrets
import socket
import ssl
import struct
import subprocess
import time

from provision import HOST, ORIGIN

@cache
def trust_context():
    context = ssl.create_default_context()
    if not context.cert_store_stats()['x509_ca']:
        # Some operator images ship Node's maintained public roots but no
        # OpenSSL bundle. Import those roots, not the certificate served by
        # the endpoint. Hostname, path and expiry verification remain on.
        roots = subprocess.check_output(
            ['node', '-e', 'process.stdout.write(require("node:tls").rootCertificates.join("\\n"))'],
            text=True, timeout=8)
        context.load_verify_locations(cadata=roots)
    return context


def tls(address):
    sock = socket.create_connection((address, 443), timeout=8)
    try:
        return trust_context().wrap_socket(sock, server_hostname=HOST)
    except BaseException:
        sock.close()
        raise


def request(address, path, *, method='GET', body=None, headers=None):
    conn = http.client.HTTPSConnection(HOST, timeout=8, context=trust_context())
    conn.sock = tls(address)
    try:
        conn.request(method, path, body=body, headers=headers or {})
        response = conn.getresponse()
        return response.status, response.read(2_000_001)
    finally:
        conn.close()


def get(address, path):
    return request(address, path)


def identity_probe(address):
    status, raw = get(address, '/api/account')
    assert status == 200
    account = json.loads(raw)
    assert account.get('available') is True and account.get('account') is None, 'Guest identity endpoint not ready'
    assert get(address, '/api/admin')[0] == 401, 'Guest unexpectedly granted admin access'
    # No account is created; .invalid cannot receive mail. The controlled
    # unauthorized response traverses the DynamoDB rate write, secret load
    # and Cognito authentication. No request body or credentials are printed.
    login = json.dumps({'email': f'iron-probe-{secrets.token_hex(8)}@example.invalid',
                        'password': secrets.token_urlsafe(32)})
    status, raw = request(address, '/api/account/login', method='POST',
                          headers={'Origin': ORIGIN, 'Content-Type': 'application/json'}, body=login)
    assert status == 401 and 'Could not sign in' in json.loads(raw).get('error', ''), f'Identity dependency probe expected invalid login (401), got {status}'
    print('Identity: configured guest path; guest admin denied; synthetic invalid login reached DynamoDB and Cognito')


class WS:
    def __init__(self, address, origin=ORIGIN, reject=False):
        self.sock = tls(address)
        self.stream = self.sock.makefile('rb')
        try:
            key = base64.b64encode(os.urandom(16)).decode('ascii')
            self.sock.sendall((f'GET /play HTTP/1.1\r\nHost: {HOST}\r\nOrigin: {origin}\r\n'
                               'Connection: Upgrade\r\nUpgrade: websocket\r\n'
                               f'Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: {key}\r\n\r\n').encode('ascii'))
            status = self.stream.readline(4096)
            if reject:
                # The server may reject with HTTP 4xx, or drop before upgrading.
                assert not status or re.match(rb'HTTP/1\.[01] 4\d\d ', status), f'Unexpected Origin rejection: {status!r}'
                self.close()
                return
            assert status.startswith(b'HTTP/1.1 101 '), f'Upgrade failed: {status!r}'
            headers = {}
            for _ in range(40):
                line = self.stream.readline(4096)
                if line == b'\r\n':
                    break
                assert b':' in line
                name, value = line.split(b':', 1)
                headers[name.lower()] = value.strip()
            expected = base64.b64encode(hashlib.sha1((key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').encode()).digest())
            assert headers.get(b'sec-websocket-accept') == expected
        except BaseException:
            self.close()
            raise

    def send(self, obj):
        self.frame(1, json.dumps(obj, separators=(',', ':')).encode())

    def frame(self, opcode, msg):
        assert len(msg) < 126
        key = os.urandom(4)
        self.sock.sendall(bytes([0x80 | opcode, 0x80 | len(msg)]) + key + bytes(v ^ key[i % 4] for i, v in enumerate(msg)))

    def receive(self, predicate):
        deadline = time.monotonic() + 10
        while time.monotonic() < deadline:
            self.sock.settimeout(max(0.1, deadline - time.monotonic()))
            header = self.stream.read(2)
            if len(header) != 2:
                raise RuntimeError('Unexpected WebSocket EOF')
            first, second = header
            assert first & 0x80 and not second & 0x80, 'Unexpected fragmented/masked server frame'
            opcode, length = first & 15, second & 127
            if length == 126:
                length, = struct.unpack('!H', self.stream.read(2))
            elif length == 127:
                length, = struct.unpack('!Q', self.stream.read(8))
            assert length <= 1_000_000, 'Unexpected oversized server frame'
            msg = self.stream.read(length)
            if opcode == 9:
                self.frame(10, msg)
            elif opcode == 8:
                raise RuntimeError('Server closed WebSocket before expected message')
            elif opcode == 1:
                obj = json.loads(msg)
                if predicate(obj):
                    return obj
        raise TimeoutError('No matching server message')

    def close(self):
        self.stream.close()
        self.sock.close()

    def __enter__(self):
        return self

    def __exit__(self, *args):
        try:
            self.frame(8, b'\x03\xe8')
        except OSError:
            pass
        self.close()


def probe(revision, *, via=None, smoke=False):
    assert re.fullmatch(r'[0-9a-f]{40}', revision), 'Use exact Git commit'
    address = via or HOST
    status, data = get(address, '/healthz')
    assert status == 200, f'Health response {status}'
    health = json.loads(data)
    assert health.get('ok') is True and health.get('revision') == revision, 'Health revision mismatch'
    root_status, root = get(address, '/')
    if smoke:
        assert health.get('mode') == 'smoke' and root_status == 503 and b'no game is deployed' in root
        print(f'TLS/health {revision}: pre-DNS smoke only; root returns 503')
        return
    assert health.get('mode') != 'smoke' and root_status == 200 and b'Iron Meridian' in root, 'Expected real game page'
    print(f'TLS/health/game HTTP {revision}: PASS')
    identity_probe(address)
    WS(address, origin='https://example.invalid', reject=True)
    with WS(address) as a, WS(address) as b:
        a_welcome = a.receive(lambda f: f.get('type') == 'welcome')
        b_welcome = b.receive(lambda f: f.get('type') == 'welcome')
        a_id, b_id = a_welcome['id'], b_welcome['id']
        assert isinstance(a_id, str) and isinstance(b_id, str) and a_id != b_id
        assert a_welcome['map']['width'] > 0 and a_welcome['tickRate'] > 0
        def world_has_both(f, ack):
            if f.get('type') != 'state' or f.get('ack', -1) < ack:
                return False
            return {a_id, b_id} <= {p['id'] for p in f['players'] if not p['bot']}
        first = a.receive(lambda f: world_has_both(f, 0))
        a.send({'type': 'input', 'seq': 1, 'mx': 0.5, 'my': -0.5, 'aim': 0.5, 'fire': False})
        result = a.receive(lambda f: world_has_both(f, 1))
        assert result['tick'] >= first['tick']
        b.receive(lambda f: world_has_both(f, 0))
    with WS(address) as reconnect:
        fresh = reconnect.receive(lambda f: f.get('type') == 'welcome')
        reconnect.receive(lambda f: f.get('type') == 'state' and any(p['id'] == fresh['id'] for p in f['players']))
    print('WSS: wrong Origin rejected; two guests share authoritative state; input acknowledged; reconnect receives state')


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('revision')
    p.add_argument('--via', help='DNS override for connect only (TLS still verifies the public hostname)')
    p.add_argument('--smoke', action='store_true')
    args = p.parse_args()
    assert not args.smoke or args.via, 'Do not probe a smoke release via customer DNS'
    probe(args.revision, via=args.via, smoke=args.smoke)


if __name__ == '__main__':
    main()
