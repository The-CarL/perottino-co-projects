"""Public read-only static page, served through a Lambda Function URL."""


def lambda_handler(event, _context):
    method = event.get('requestContext', {}).get('http', {}).get('method')
    if event.get('rawPath') != '/':
        return {'statusCode': 404, 'body': 'Not Found'}
    if method not in {'GET', 'HEAD'}:
        return {'statusCode': 405, 'headers': {'Allow': 'GET, HEAD'},
                'body': 'Method Not Allowed'}
    return {'statusCode': 200, 'headers': {
        'Content-Type': 'text/html; charset=utf-8',
        'X-Content-Type-Options': 'nosniff',
    }, 'body': HTML if method == 'GET' else ''}
