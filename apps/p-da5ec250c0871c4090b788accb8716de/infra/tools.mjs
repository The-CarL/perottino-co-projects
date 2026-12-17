// Install the exact verified Linux x64 build tools into a private directory.
import { createHash } from 'node:crypto';
import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { resolve, join } from 'node:path';

if (process.argv.length !== 3 || process.platform !== 'linux' || process.arch !== 'x64') {
  throw new Error('Usage on Linux x64: node infra/tools.mjs PRIVATE_TOOL_DIR');
}
const dir = resolve(process.argv[2]);
await mkdir(dir, { recursive: true, mode: 0o700 });
const tools = [
  {
    url: 'https://nodejs.org/dist/v22.24.0/node-v22.24.0-linux-x64.tar.gz',
    sha: '041b90ba23e6cdf953295aa9eb437e4eba1e161eb492d52b63c1860ae428a463',
    ready: 'node-v22.24.0-linux-x64/bin/node',
    args: ['-xzf'],
  },
  {
    url: 'https://github.com/google/go-containerregistry/releases/download/v0.20.6/go-containerregistry_Linux_x86_64.tar.gz',
    sha: 'c1d593d01551f2c9a3df5ca0a0be4385a839bd9b86d4a76e18d7b17d16559127',
    ready: 'crane',
    args: ['-xzf'],
    paths: ['crane'],
  },
  {
    url: 'https://registry.npmjs.org/ws/-/ws-8.23.3.tgz',
    sha: 'e993eee1617a52afb37bb28de867bff23d8b86cde76582d899b43b3a573d80e3',
    ready: 'smoke/node_modules/ws/package.json',
    subdir: 'smoke/node_modules/ws',
    args: ['-xzf'],
  },
];
for (const tool of tools) {
  const path = join(dir, tool.url.split('/').at(-1));
  let archive;
  try { archive = await readFile(path); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  if (!archive) {
    const res = await fetch(tool.url, { signal: AbortSignal.timeout(90_000) });
    if (!res.ok) throw new Error(`Tool download returned ${res.status}`);
    archive = Buffer.from(await res.arrayBuffer());
  }
  if (createHash('sha256').update(archive).digest('hex') !== tool.sha) {
    throw new Error(`Checksum mismatch for ${tool.ready}`);
  }
  const tmp = path + '.tmp';
  try {
    await writeFile(tmp, archive, { mode: 0o600 });
    const dest = tool.subdir ? join(dir, tool.subdir) : dir;
    await mkdir(dest, { recursive: true, mode: 0o700 });
    execFileSync('tar', [...tool.args, tmp, '-C', dest, ...(tool.subdir ? ['--strip-components=1'] : []), ...(tool.paths || [])]);
    if (!tool.subdir) await chmod(join(dir, tool.ready), 0o700);
    await rename(tmp, path);
  } finally {
    await rm(tmp, { force: true });
  }
}
console.log('Verified Node 22.24.0, crane 0.20.6 and ws 8.23.3 (smoke only)');
