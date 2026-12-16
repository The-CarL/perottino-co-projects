import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { bundledHandler } from './build.mjs';

const require = createRequire(import.meta.url);
const directory = mkdtempSync(join(tmpdir(), 'lantern-preview-'));
const filename = join(directory, 'index.cjs');
writeFileSync(filename, bundledHandler('0'.repeat(40)));
const { handler } = require(filename);
rmSync(directory, { recursive: true });
const port = Number(process.env.PORT || 4371);
createServer(async (req, res) => {
  try {
    const result = await handler({ rawPath: req.url.split('?')[0], requestContext: { http: { method: req.method } } });
    res.writeHead(result.statusCode, result.headers).end(result.body);
  } catch {
    res.writeHead(500, { 'cache-control': 'no-store' }).end();
  }
}).listen(port, '127.0.0.1', () => console.log(`Local preview: http://127.0.0.1:${port}`));
