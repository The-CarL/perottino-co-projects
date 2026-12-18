import { isIP } from 'node:net';
import { bad, IdentityError } from './domain.mjs';

export const SESSION_COOKIE = '__Host-iron_session';
export const SIGNUP_COOKIE = '__Host-iron_signup';
export function getCookie(req, name) {
  const pairs = String(req.headers.cookie ?? '').split(';');
  const prefix = `${name}=`;
  const matches = pairs.map((s) => s.trim()).filter((s) => s.startsWith(prefix));
  return matches.length === 1 ? matches[0].slice(prefix.length) : '';
}
export const cookie = (name, value, age) => `${name}=${value}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${age}`;
export function setCookie(res, name, value, age) {
  const existing = res.getHeader('Set-Cookie');
  res.setHeader('Set-Cookie', [...(Array.isArray(existing) ? existing : existing ? [existing] : []), cookie(name, value, age)]);
}
export function clientIP(req, trustALB) {
  if (trustALB) {
    // The service must accept traffic only from an ALB in append mode, with client-port preservation off.
    const rightmost = String(req.headers['x-forwarded-for'] ?? '').split(',').at(-1)?.trim();
    if (isIP(rightmost)) return rightmost;
  }
  return req.socket.remoteAddress ?? 'unknown';
}
export async function readObject(req) {
  if (String(req.headers['content-type'] ?? '').split(';', 1)[0].trim().toLowerCase() !== 'application/json') {
    throw new IdentityError(415, 'unsupported_media_type', 'Send a JSON request.');
  }
  const limit = 4096;
  const tooLarge = () => new IdentityError(413, 'payload_too_large', 'This request is too large.');
  if (Number(req.headers['content-length']) > limit) throw tooLarge();
  let n = 0;
  const chunks = [];
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    n += chunk.length;
    if (n > limit) throw tooLarge();
    chunks.push(chunk);
  }
  let raw;
  try { raw = JSON.parse(Buffer.concat(chunks, n).toString('utf8')); } catch { throw bad('Send a valid JSON object.'); }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw bad('Send a valid JSON object.');
  return raw;
}
export function json(res, status, body) {
  const payload = JSON.stringify(body);
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (status === 429) res.setHeader('Retry-After', '60');
  res.end(payload);
}
