import json
import unittest

from board import serve
from request import valid_endpoint
from smoke import verify
from test_board import MemoryStore


class SmokeTest(unittest.TestCase):
    def call(self, method, path, body, anonymous):
        if anonymous:
            return 403, b''
        event = {'version': '2.0', 'routeKey': '$default', 'body': json.dumps(body),
                 'rawPath': path, 'requestContext': {'http': {'method': method}}}
        result = serve(event, self.store, 'a' * 40)
        return result['statusCode'], result['body'].encode()

    def setUp(self):
        self.store = MemoryStore()

    def test_accepts_both_lambda_url_domains_without_opening_host_allowlist(self):
        for suffix in ('on.aws', 'amazonaws.com'):
            self.assertTrue(valid_endpoint('https://abc123.lambda-url.us-east-1.' + suffix))
        self.assertFalse(valid_endpoint('https://abc123.lambda-url.us-east-1.on.aws.example.com'))
        self.assertFalse(valid_endpoint('https://abc123.lambda-url.us-west-2.on.aws'))

    def test_smoke_against_local_board_with_mock_function_url(self):
        self.assertEqual(verify(self.call, 'a' * 40), (403,) * 4)
        self.assertEqual([item['status'] for item in self.store.data.values()], ['In Progress'])

    def test_reject_wrong_ui_revision(self):
        with self.assertRaisesRegex(ValueError, 'expected revision'):
            verify(self.call, 'b' * 40)
        self.assertFalse(self.store.data)

    def test_reject_unexpected_anonymous_success(self):
        def call(method, path, body, anonymous):
            if anonymous and method == 'GET' and path == '/':
                return 200, b''
            return self.call(method, path, body, anonymous)

        with self.assertRaisesRegex(ValueError, 'unsigned.*got 200'):
            verify(call, 'a' * 40)
        self.assertFalse(self.store.data)
