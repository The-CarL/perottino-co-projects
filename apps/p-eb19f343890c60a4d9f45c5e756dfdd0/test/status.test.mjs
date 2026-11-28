import test from 'node:test';
import assert from 'node:assert/strict';
import { statusText } from '../public/status.mjs';

test('status is Ready before checking', () => {
  assert.equal(statusText(false), 'Ready');
});

test('status is Verified after checking', () => {
  assert.equal(statusText(true), 'Verified');
});
