import {isIP} from 'node:net';
export const PUBLIC = 'https://game.apps.co.carloperottino.com';
export function allowedOrigin(req, production) {
  const origin = req.headers.origin;
  if (production) return origin === PUBLIC && req.headers.host === new URL(PUBLIC).host;
  return /^http:\/\/(localhost|127\.0\.0\.1)(:\d{1,5})?$/.test(origin) && origin === 'http://' + req.headers.host;
}
// Only the final address is appended by our ALB. Tasks accept no other ingress.
export function remote(req, production) {
  const last = production && req.headers['x-forwarded-for']?.split(',').at(-1).trim();
  return (last && isIP(last)) ? last : req.socket.remoteAddress;
}
export function gate(burst, perMinute) {
  const buckets = new Map();
  return (key, now = Date.now()) => {
    let b = buckets.get(key);
    if (!b) {
      if (buckets.size >= 16384) for (const [k,v] of buckets) if (now - v.at > 180000) buckets.delete(k);
      if (buckets.size >= 16384) return false;
      b = {at:now, left:burst}; buckets.set(key, b);
    }
    b.left = Math.min(burst, b.left + Math.max(0,now-b.at)*perMinute/60000);
    b.at = now;
    if (b.left < 1) return false;
    b.left--;
    return true;
  };
}
export const object = value => !!value && typeof value === 'object' && !Array.isArray(value);
export function safeInput(packet) {
  if (!object(packet) || typeof packet.fire !== 'boolean' ||
    ![packet.x, packet.y, packet.aim].every(v => Number.isFinite(v) && Math.abs(v) <= 100)) return null;
  const len = Math.max(1, Math.hypot(packet.x,packet.y));
  return {x:packet.x/len, y:packet.y/len, aim:packet.aim%(Math.PI*2), fire:packet.fire};
}
export function validateConfig(value, spec) {
  if (!object(value) || Object.keys(value).length !== Object.keys(spec).length) return false;
  return Object.entries(spec).every(([key, {min,max,step}]) => {
    if (!Object.hasOwn(value,key)) return false;
    const n = value[key], steps = (n-min)/step;
    return Number.isFinite(n) && n >= min && n <= max && Math.abs(steps-Math.round(steps)) < 1e-6;
  });
}
export function guest(packet, number) {
  const n = typeof packet.name === 'string' ? packet.name.replace(/[^a-zA-Z0-9 _-]/g,'').trim().slice(0,16) : '';
  const name = n || `Rider ${number}`;
  const color = typeof packet.color === 'string' && /^#[a-f\d]{6}$/i.test(packet.color) ? packet.color : '#27dffa';
  return {name,color,preferences:{sound:true,shake:true}};
}
