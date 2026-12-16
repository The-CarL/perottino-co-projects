import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { bundleGuest } from '../bundle.mjs';
import { zipGuest, zipGuestFromGit } from '../zip-guest.mjs';

test('guest ZIP is deterministic and contains only the exact Lambda handler', t => {
  const assetDir = mkdtempSync(join(tmpdir(), 'lantern-zip-'));
  t.after(() => rmSync(assetDir, { recursive: true, force: true }));
  for (const file of ['index.html', 'style.css', 'client.mjs', 'input.mjs', 'scene.mjs', 'transport.mjs', 'extra.txt']) {
    writeFileSync(join(assetDir, file), file);
  }
  const config = { build: 'a'.repeat(40), assetDir };
  const zip = zipGuest(config);
  assert.deepEqual(zipGuest(config), zip);
  const entry = execFileSync('python3', ['-c', `
import io, sys, zipfile
with zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read())) as archive:
    assert archive.namelist() == ["index.js"]
    assert archive.testzip() is None
    assert archive.getinfo("index.js").date_time == (1980, 1, 1, 0, 0, 0)
    sys.stdout.buffer.write(archive.read("index.js"))
`], { input: zip });
  assert.equal(entry.toString('utf8'), bundleGuest(config));
  assert.notDeepEqual(zipGuest({ ...config, build: 'b'.repeat(40) }), zip);
});

test('Git-pinned ZIP embeds the exact commit, not staged or dirty release inputs', t => {
  const repoDir = mkdtempSync(join(tmpdir(), 'lantern-git-zip-'));
  t.after(() => rmSync(repoDir, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', [
    '-C', repoDir, '-c', 'user.name=Lantern fixture', '-c', 'user.email=fixture@example.invalid',
    '-c', 'commit.gpgSign=false', ...args,
  ], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git('init', '-q', '--object-format=sha1');
  for (const dir of ['live2d/release', 'live2d/world', 'live2d/stormglass', 'live2d/client/public']) {
    mkdirSync(join(repoDir, dir), { recursive: true });
  }
  for (const location of [
    'release/guest-app.cjs', 'release/dispatch.cjs', 'world/api.cjs', 'world/dynamo.cjs', 'world/world.cjs',
    'stormglass/api.cjs', 'stormglass/world.cjs',
  ]) writeFileSync(join(repoDir, 'live2d', location), `/* ${location} */\n`);
  for (const file of ['index.html', 'style.css', 'client.mjs', 'input.mjs', 'scene.mjs', 'transport.mjs']) {
    writeFileSync(join(repoDir, 'live2d/client/public', file), file);
  }
  git('add', '.');
  git('commit', '-qm', 'Reviewed fixture');
  const build = git('rev-parse', 'HEAD');
  const archive = zipGuestFromGit({ repoDir, build });
  const stormglass = zipGuestFromGit({ repoDir, build, game: 'stormglass' });
  const readPinnedFile = path => git('show', `${build}:${path}`) + (path.endsWith('.cjs') ? '\n' : '');
  assert.deepEqual(archive, zipGuest({ build, readPinnedFile }));
  assert.deepEqual(stormglass, zipGuest({ build, readPinnedFile, game: 'stormglass' }));
  assert.notDeepEqual(stormglass, archive);
  writeFileSync(join(repoDir, 'live2d/stormglass/world.cjs'), 'UNREVIEWED-STORMGLASS');
  assert.deepEqual(zipGuestFromGit({ repoDir, build, game: 'stormglass' }), stormglass);
  writeFileSync(join(repoDir, 'live2d/world/world.cjs'), 'UNREVIEWED-WORLD');
  git('add', 'live2d/world/world.cjs');
  writeFileSync(join(repoDir, 'live2d/client/public/index.html'), 'UNREVIEWED-CLIENT');
  assert.deepEqual(zipGuestFromGit({ repoDir, build }), archive);
  git('add', '.');
  git('commit', '-qm', 'Different bytes');
  assert.notDeepEqual(zipGuestFromGit({ repoDir, build: git('rev-parse', 'HEAD') }), archive);
  assert.throws(() => zipGuestFromGit({ repoDir, build: 'HEAD' }), /full Git SHA/);
  const blob = git('rev-parse', `${build}:live2d/client/public/index.html`);
  assert.throws(() => zipGuestFromGit({ repoDir, build: blob }), /Git commit/);
  git('rm', 'live2d/client/public/index.html');
  symlinkSync('style.css', join(repoDir, 'live2d/client/public/index.html'));
  git('add', 'live2d/client/public/index.html');
  git('commit', '-qm', 'Linked asset');
  assert.throws(() => zipGuestFromGit({ repoDir, build: git('rev-parse', 'HEAD') }),
    /Missing or non-file release input .*live2d\/client\/public\/index\.html/);
  git('rm', 'live2d/client/public/index.html');
  git('commit', '-qm', 'Missing asset');
  assert.throws(() => zipGuestFromGit({ repoDir, build: git('rev-parse', 'HEAD') }),
    /Missing or non-file release input .*live2d\/client\/public\/index\.html/);
});
