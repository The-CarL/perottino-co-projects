// Isolated private-DNS preflight artifact; not the Iron Meridian application.
import {createServer} from 'node:http';
const app = createServer((req, res) => {
  if (req.method === 'GET' && req.url === '/healthz') {
    res.writeHead(200, {'Content-Type': 'application/json', 'Cache-Control': 'no-store'});
    return res.end(JSON.stringify({ok: true, revision: process.env.RELEASE_SHA, mode: 'smoke'}));
  }
  res.writeHead(503, {'Content-Type': 'text/plain', 'Cache-Control': 'no-store'});
  res.end('Iron Meridian infrastructure smoke only — no game is deployed.\n');
});
app.listen(+(process.env.PORT || 8080), '0.0.0.0');
process.on('SIGTERM', () => app.close());
