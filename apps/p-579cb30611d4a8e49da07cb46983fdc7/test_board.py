import json
import unittest
from unittest.mock import Mock

from board import DynamoStore, MissingIssue, serve


class MemoryStore:
    def __init__(self):
        self.data = {}

    def create(self, issue):
        self.data[issue['id']] = issue.copy()

    def get(self, key):
        return self.data.get(key)

    def list(self):
        return list(self.data.values()), False

    def move(self, key, status):
        if key not in self.data:
            raise MissingIssue
        self.data[key]['status'] = status
        return self.data[key]


class BoardTest(unittest.TestCase):
    def setUp(self):
        self.store = MemoryStore()

    def call(self, route, body=None, key=''):
        method, path = route.split(' ', 1)
        return serve({'version': '2.0', 'routeKey': '$default', 'body': json.dumps(body),
                      'rawPath': path.replace('{id}', key), 'requestContext': {'http': {'method': method}}},
                     self.store, 'test-revision')

    def test_create_move_fresh_read_and_render(self):
        created = self.call('POST /issues', {'title': '<script>synthetic</script>'})
        self.assertEqual(created['statusCode'], 201)
        issue = json.loads(created['body'])
        self.assertEqual(issue['status'], 'Open')
        key = issue['id']
        self.assertEqual(self.call('PATCH /issues/{id}', {'status': 'In Progress'}, key)['statusCode'], 200)
        fresh = self.call('GET /issues/{id}', key=key)
        self.assertEqual(json.loads(fresh['body'])['status'], 'In Progress')
        ui = self.call('GET /')
        self.assertIn('crew-95a7115d', ui['body'])
        self.assertIn('test-revision', ui['body'])
        self.assertIn('&lt;script&gt;synthetic&lt;/script&gt;', ui['body'])
        self.assertNotIn('<script>', ui['body'])
        self.assertEqual(ui['headers']['cache-control'], 'no-store')

    def test_validation_and_missing_issue(self):
        self.assertEqual(self.call('POST /issues', {'title': '  '})['statusCode'], 400)
        self.assertEqual(self.call('POST /issues', ['not an object'])['statusCode'], 400)
        key = '00000000-0000-0000-0000-000000000000'
        self.assertEqual(self.call('PATCH /issues/{id}', {'status': 'Unknown'}, key)['statusCode'], 400)
        self.assertEqual(self.call('PATCH /issues/{id}', {'status': 'Done'}, key)['statusCode'], 404)
        self.assertEqual(self.call('GET /issues/{id}', key='bad-id')['statusCode'], 404)
        self.assertEqual(self.call('GET /not-found')['statusCode'], 404)
        self.assertEqual(self.call('POST /issues/')['statusCode'], 404)
        self.assertFalse(self.store.data)

    def test_dynamo_fresh_read_and_conditional_update(self):
        table = Mock()
        table.get_item.return_value = {'Item': {'id': 'sample', 'status': 'Done'}}
        table.update_item.return_value = {'Attributes': {'id': 'sample', 'status': 'Done'}}
        store = DynamoStore(table)
        self.assertEqual(store.move('sample', 'Done')['status'], 'Done')
        self.assertEqual(table.update_item.call_args.kwargs['ConditionExpression'], 'attribute_exists(id)')
        self.assertEqual(store.get('sample')['status'], 'Done')
        table.get_item.assert_called_once_with(Key={'id': 'sample'}, ConsistentRead=True)


if __name__ == '__main__':
    unittest.main()
