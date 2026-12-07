import unittest

from template import source, template


class PageTest(unittest.TestCase):
    def request(self, method, path='/'):
        module = {}
        exec(source(), module)
        return module['lambda_handler']({
            'rawPath': path, 'requestContext': {'http': {'method': method}},
        }, None)

    def test_get(self):
        result = self.request('GET')
        self.assertEqual(result['statusCode'], 200)
        self.assertEqual(result['headers']['Content-Type'], 'text/html; charset=utf-8')
        self.assertIn('<h1>Hello World</h1>', result['body'])
        self.assertIn('crew-95a7115d', result['body'])

    def test_head(self):
        result = self.request('HEAD')
        self.assertEqual((result['statusCode'], result['body']), (200, ''))

    def test_post_and_missing_path(self):
        self.assertEqual(self.request('POST')['statusCode'], 405)
        self.assertEqual(self.request('GET', '/missing')['statusCode'], 404)

    def test_public_invoke_is_url_only(self):
        grant = template()['Resources']['PublicUrlOnlyInvoke']['Properties']
        self.assertEqual(grant['Action'], 'lambda:InvokeFunction')
        self.assertIs(grant['InvokedViaFunctionUrl'], True)


if __name__ == '__main__':
    unittest.main()
