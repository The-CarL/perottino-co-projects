import json
import unittest

from board import serve
from smoke import verify
from test_board import MemoryStore


class SmokeTest(unittest.TestCase):
    def call(self, method, path, body, anonymous):
        if anonymous:
            return 403, b''
        route = '/issues/{id}' if path.count('/') == 2 else path
        event = {'routeKey': f'{method} {route}', 'body': json.dumps(body),
                 'pathParameters': {'id': path.rsplit('/', 1)[-1]}}
        result = serve(event, self.store, 'a' * 40)
        return result['statusCode'], result['body'].encode()

    def setUp(self):
        self.store = MemoryStore()

    def test_smoke_against_local_board_with_mock_gateway(self):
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
