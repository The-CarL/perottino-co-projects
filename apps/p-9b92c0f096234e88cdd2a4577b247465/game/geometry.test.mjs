import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  angleDelta,
  circleIntersectsRect,
  clamp,
  segmentCircleT,
  segmentRectT,
  wrapAngle,
} from './geometry.mjs';

const rect = Object.freeze({ x: 2, y: 3, w: 4, h: 5 });

function close(actual, expected) {
  assert.equal(typeof actual, 'number');
  assert.ok(Math.abs(actual - expected) <= 1e-12, `${actual} != ${expected}`);
}

test('clamp limits a value to an inclusive interval', () => {
  assert.equal(clamp(-2, 0, 5), 0);
  assert.equal(clamp(7, 0, 5), 5);
  assert.equal(clamp(4, 0, 5), 4);
  assert.equal(clamp(4, 2, 2), 2);
});

test('wrapAngle wraps in either direction and excludes positive pi', () => {
  assert.equal(wrapAngle(-Math.PI), -Math.PI);
  assert.equal(wrapAngle(Math.PI), -Math.PI);
  assert.equal(wrapAngle(-2 * Math.PI), 0);
  assert.equal(wrapAngle(-Number.EPSILON), -Number.EPSILON);
  close(wrapAngle(10 * Math.PI + 0.25), 0.25);
  close(wrapAngle(-10 * Math.PI - 0.25), -0.25);
  for (const angle of [Math.PI - 2e-15, -Math.PI - 2e-15, 1e10, -1e10]) {
    const wrapped = wrapAngle(angle);
    assert.ok(wrapped >= -Math.PI && wrapped < Math.PI);
  }
});

test('angleDelta takes the signed shortest turn and maps a half-turn to -pi', () => {
  close(angleDelta(3, -3), 2 * Math.PI - 6);
  close(angleDelta(-3, 3), 6 - 2 * Math.PI);
  close(angleDelta(2 * Math.PI + 1, 1.25), 0.25);
  assert.equal(angleDelta(0, Math.PI), -Math.PI);
  assert.equal(angleDelta(1, 1), 0);
});

test('segmentRectT finds the first hit in either direction and clips to the segment', () => {
  assert.equal(segmentRectT(0, 4, 8, 4, rect), 0.25);
  assert.equal(segmentRectT(8, 4, 0, 4, rect), 0.25);
  assert.equal(segmentRectT(4, 1, 4, 9, rect), 0.25);
  assert.equal(segmentRectT(4, 10, 4, 2, rect), 0.25);
  assert.equal(segmentRectT(0, 1, 8, 9, rect), 0.25);
  assert.equal(segmentRectT(0, 4, 1, 4, rect), null);
  assert.equal(segmentRectT(1, 4, 0, 4, rect), null);
  assert.equal(segmentRectT(0, 2, 8, 2, rect), null);
  assert.equal(segmentRectT(1, 0, 1, 9, rect), null);
});

test('segmentRectT includes starts inside, zero-length hits, edges and corners', () => {
  assert.equal(segmentRectT(3, 4, 3, 9, rect), 0);
  assert.equal(segmentRectT(3, 4, 3, 4, rect), 0);
  assert.equal(segmentRectT(2, 3, 0, 1, rect), 0);
  assert.equal(segmentRectT(6, 8, 6, 8, rect), 0);
  assert.equal(segmentRectT(7, 8, 7, 8, rect), null);
  assert.equal(segmentRectT(0, 3, 4, 3, rect), 0.5);
  assert.equal(segmentRectT(0, 5, 4, 1, rect), 0.5);
  assert.equal(segmentRectT(0, 1, 2, 3, rect), 1);
  assert.equal(segmentRectT(0, 0, 4, 4, { x: 2, y: 2, w: 0, h: 0 }), 0.5);
});

test('segmentRectT applies padding to every edge without mutating the rectangle', () => {
  assert.equal(segmentRectT(0, 2, 4, 2, rect, 1), 0.25);
  assert.equal(segmentRectT(8, 9, 4, 9, rect, 1), 0.25);
  assert.equal(segmentRectT(1, 2, 1, 2, rect, 1), 0);
  assert.equal(segmentRectT(0, 2, 4, 2, rect, 0.5), null);
});

test('segmentCircleT finds the entrance, not the exit or an extension hit', () => {
  assert.equal(segmentCircleT(-5, 0, 5, 0, 0, 0, 2), 0.3);
  assert.equal(segmentCircleT(5, 0, -5, 0, 0, 0, 2), 0.3);
  assert.equal(segmentCircleT(0, -5, 0, 5, 0, 0, 2), 0.3);
  close(segmentCircleT(-5, -5, 5, 5, 0, 0, Math.SQRT2), 0.4);
  assert.equal(segmentCircleT(-5, 0, -2, 0, 0, 0, 2), 1);
  assert.equal(segmentCircleT(-5, 0, -3, 0, 0, 0, 2), null);
  assert.equal(segmentCircleT(-5, 0, -6, 0, 0, 0, 2), null);
  assert.equal(segmentCircleT(-5, 3, 5, 3, 0, 0, 2), null);
});

test('segmentCircleT includes tangencies, starts inside, and point contacts', () => {
  assert.equal(segmentCircleT(-5, 2, 5, 2, 0, 0, 2), 0.5);
  assert.equal(segmentCircleT(2, -5, 2, 0, 0, 0, 2), 1);
  assert.equal(segmentCircleT(-2, -11, 10, 5, 0, 0, 0), null);
  assert.equal(segmentCircleT(-2, -11, 10, 5, 0, 0, 5), 0.5);
  assert.equal(segmentCircleT(-2, -11, 4, -3, 0, 0, 5), 1);
  assert.equal(segmentCircleT(-3, 0.1, 0, 0.1, 0, 0, 0.1), 1);
  assert.equal(segmentCircleT(-5, 2 + 1e-12, 5, 2 + 1e-12, 0, 0, 2), null);
  assert.equal(segmentCircleT(1, 0, 5, 0, 0, 0, 2), 0);
  assert.equal(segmentCircleT(2, 0, 5, 0, 0, 0, 2), 0);
  assert.equal(segmentCircleT(1, 0, 1, 0, 0, 0, 2), 0);
  assert.equal(segmentCircleT(3, 0, 3, 0, 0, 0, 2), null);
  assert.equal(segmentCircleT(-2, -1, 2, 1, 0, 0, 0), 0.5);
});

test('segmentCircleT preserves small positive entries and small clearances', () => {
  const gap = 2 ** -40;
  const t = segmentCircleT(1 + gap, 0, -10, 0, 0, 0, 1);
  close(t / gap, 1 / (11 + gap));
  assert.equal(segmentCircleT(-1e8, 1.01, 1e8, 1.01, 0, 0, 1), null);
});

test('circleIntersectsRect includes edge and corner tangencies but rejects near misses', () => {
  assert.equal(circleIntersectsRect(3, 4, 0, rect), true);
  assert.equal(circleIntersectsRect(0, 5, 2, rect), true);
  assert.equal(circleIntersectsRect(9, 12, 5, rect), true);
  assert.equal(circleIntersectsRect(9, 12, 5 - 1e-12, rect), false);
  assert.equal(circleIntersectsRect(0, 5, 2 - 1e-12, rect), false);
  assert.equal(circleIntersectsRect(7, 8, 0, rect), false);
  assert.equal(circleIntersectsRect(1, 2, 1, rect), false);
  assert.equal(circleIntersectsRect(6, 8, 0, rect), true);
});
