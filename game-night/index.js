'use strict';

exports.handler = async ({rawPath, requestContext}) => {
  const method = requestContext.http.method;
  const statusCode = rawPath !== '/' ? 404 : ['GET', 'HEAD'].includes(method) ? 200 : 405;
  const headers = {
    'content-type': 'text/plain; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    'content-security-policy': "default-src 'none'; frame-ancestors 'none'",
  };
  if (statusCode === 405) headers.allow = 'GET, HEAD';
  return {statusCode, headers, body: method === 'HEAD' ? '' : {
    200: `Game Night / Secret Pick\nHTTPS check only. Rooms are not open yet.\nBuild: ${process.env.GAME_NIGHT_BUILD || 'local'}\n`,
    404: 'Not found\n',
    405: 'Method not allowed\n',
  }[statusCode]};
};
