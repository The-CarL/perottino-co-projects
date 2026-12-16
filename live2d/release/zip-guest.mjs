import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { bundleGuest } from './bundle.mjs';

// Use one stored file with fixed metadata. The client payload within it is
// already compressed by bundleGuest; this archive does not need dependencies.
const zipSingleFile = `
import io, sys, zipfile
data = sys.stdin.buffer.read()
output = io.BytesIO()
with zipfile.ZipFile(output, "w", compression=zipfile.ZIP_STORED) as archive:
    entry = zipfile.ZipInfo("index.js", date_time=(1980, 1, 1, 0, 0, 0))
    entry.create_system = 3
    entry.external_attr = 0o100644 << 16
    archive.writestr(entry, data)
sys.stdout.buffer.write(output.getbuffer())
`;

export function zipGuest(config) {
  return execFileSync('python3', ['-c', zipSingleFile], {
    input: bundleGuest(config), maxBuffer: 8 * 1024 * 1024,
  });
}

// Release entry point: the embedded SHA identifies the actual source and asset
// blobs baked into the ZIP, not a label supplied separately from those files.
export function zipGuestFromGit({ build, repoDir, game }) {
  if (!/^[a-f0-9]{40}$/.test(build ?? '')) throw new TypeError('Expected full Git SHA');
  if (!repoDir) throw new TypeError('Expected the Git repository directory');
  const git = (...args) => execFileSync('git', [
    '--no-replace-objects', '-C', repoDir, ...args,
  ], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 8 * 1024 * 1024 });
  if (git('cat-file', '-t', build).trim() !== 'commit') throw new TypeError('Expected a Git commit');
  return zipGuest({
    build, game,
    readPinnedFile(path) {
      const row = git('ls-tree', '-z', build, '--', path);
      const [, oid, filename] = /^100(?:644|755) blob ([a-f0-9]{40})\t([^\0]+)\0$/.exec(row) ?? [];
      if (filename !== path) throw new Error(`Missing or non-file release input in ${build}: ${path}`);
      return git('cat-file', 'blob', oid);
    },
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [modeOrBuild, pathOrBuild, output, game, ...extra] = process.argv.slice(2);
  if (!output || extra.length) {
    throw new Error('Usage (from repo root): node zip-guest.mjs --from-git <full-sha> <new-output.zip> [stormglass]');
  }
  const pinned = modeOrBuild === '--from-git';
  const build = pinned ? pathOrBuild : modeOrBuild;
  const archive = pinned
    ? zipGuestFromGit({ build, repoDir: process.cwd(), game })
    : zipGuest({ build, assetDir: pathOrBuild, game });
  writeFileSync(output, archive, { flag: 'wx', mode: 0o600 });
  console.log(JSON.stringify({
    build, source: pinned ? 'git-objects' : 'local-fixture', entry: 'index.js', bytes: archive.length,
    ...(game === 'stormglass' ? { world: game } : {}),
    sha256: createHash('sha256').update(archive).digest('hex'),
  }));
}
