import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { bundleGuest } from '../bundle.mjs';
import { zipGuest } from '../zip-guest.mjs';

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
