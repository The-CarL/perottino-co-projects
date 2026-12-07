"""Issue board routes; authentication is enforced by the IAM Lambda Function URL."""
import base64
import html
import json
import os
import uuid

STATES = ('Open', 'In Progress', 'Done')
MARKER = 'crew-95a7115d'


class MissingIssue(Exception):
    pass


class DynamoStore:
    def __init__(self, table):
        self.table = table

    def create(self, issue):
        self.table.put_item(Item=issue, ConditionExpression='attribute_not_exists(id)')

    def get(self, key):
        return self.table.get_item(Key={'id': key}, ConsistentRead=True).get('Item')

    def move(self, key, status):
        try:
            return self.table.update_item(
                Key={'id': key}, UpdateExpression='SET #status = :status',
                ExpressionAttributeNames={'#status': 'status'},
                ExpressionAttributeValues={':status': status},
                ConditionExpression='attribute_exists(id)', ReturnValues='ALL_NEW',
            )['Attributes']
        except self.table.meta.client.exceptions.ConditionalCheckFailedException as exc:
            raise MissingIssue from exc

    def list(self):
        # Bound reads for this small board and signal truncation in the UI.
        result = self.table.scan(Limit=100, ConsistentRead=True)
        return result['Items'], bool(result.get('LastEvaluatedKey'))


def response(code, body, is_html=False):
    return {'statusCode': code, 'headers': {
        'content-type': ('text/html' if is_html else 'application/json') + '; charset=utf-8',
        'cache-control': 'no-store', 'x-content-type-options': 'nosniff',
        'content-security-policy': "default-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
    }, 'body': body if is_html else json.dumps(body)}


def payload(event):
    body = event.get('body') or ''
    if len(body) > 4096:
        raise ValueError
    if event.get('isBase64Encoded'):
        body = base64.b64decode(body, validate=True)
    data = json.loads(body)
    if not isinstance(data, dict):
        raise ValueError
    return data


def serve(event, store, revision):
    method = (event.get('requestContext') or {}).get('http', {}).get('method')
    path = event.get('rawPath') or ''
    if method == 'GET' and path == '/':
        issues, truncated = store.list()
        sections = []
        for status in STATES:
            rows = ''.join(f"<li>{html.escape(issue['title'])} <code>{html.escape(issue['id'])}</code></li>"
                           for issue in issues if issue['status'] == status)
            sections.append(f'<section><h2>{status}</h2><ul>{rows or "<li>No issues</li>"}</ul></section>')
        notice = '<p>Showing at most 100 issues.</p>' if truncated else ''
        return response(200, f'<!doctype html><html lang="en"><meta charset="utf-8">'
                        f'<title>Internal Issue Board</title><h1>Internal Issue Board</h1>'
                        f'<p>{MARKER} · Revision <code>{html.escape(revision)}</code></p>'
                        f'{notice}{"".join(sections)}</html>', True)
    if method == 'POST' and path == '/issues':
        try:
            data = payload(event)
            title = data.get('title')
            if set(data) != {'title'} or not isinstance(title, str) or not 1 <= len(title.strip()) <= 160:
                raise ValueError
        except (ValueError, TypeError):
            return response(400, {'error': 'Provide a title of 1–160 characters'})
        issue = {'id': str(uuid.uuid4()), 'title': title.strip(), 'status': 'Open'}
        store.create(issue)
        return response(201, issue)
    if method in ('GET', 'PATCH') and path.startswith('/issues/'):
        key = path.removeprefix('/issues/')
        try:
            if str(uuid.UUID(key)) != key:
                raise ValueError
        except ValueError:
            return response(404, {'error': 'Issue not found'})
        if method == 'GET':
            issue = store.get(key)
        else:
            try:
                data = payload(event)
                if set(data) != {'status'} or data.get('status') not in STATES:
                    raise ValueError
            except (ValueError, TypeError):
                return response(400, {'error': 'Status must be Open, In Progress or Done'})
            try:
                issue = store.move(key, data['status'])
            except MissingIssue:
                issue = None
        return response(200, issue) if issue else response(404, {'error': 'Issue not found'})
    return response(404, {'error': 'Route not found'})


def handler(event, context):
    import boto3
    table = boto3.resource('dynamodb').Table(os.environ['TABLE_NAME'])
    return serve(event, DynamoStore(table), os.environ['REVISION'])
