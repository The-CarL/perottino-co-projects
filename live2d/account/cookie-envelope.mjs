const maxCookieLength = 8192;
const cookieName = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
const cookieOctets = '[\\x21\\x23-\\x2b\\x2d-\\x3a\\x3c-\\x5b\\x5d-\\x7e]*';
const cookieValue = new RegExp(`^(?:${cookieOctets}|"${cookieOctets}")$`);

export class InvalidCookieEnvelope extends TypeError {
  constructor(code = 'invalid_cookie_envelope') {
    super(code);
  }
}

export function splitCookieHeader(value) {
  // Commas are not Cookie delimiters. A proxy may have coalesced header
  // fields with a comma; accepting that would let a credential disappear.
  if (typeof value !== 'string' || value.length > maxCookieLength || /[^\x20-\x7e]|,/.test(value)) {
    throw new InvalidCookieEnvelope();
  }
  const parts = [];
  for (const entry of value.split(';')) {
    const part = entry.trim();
    if (!part) continue;
    const separator = part.indexOf('=');
    const name = (separator < 0 ? part : part.slice(0, separator)).trim();
    if (!cookieName.test(name)) throw new InvalidCookieEnvelope();
    if (separator < 0) {
      // Keep bare names visible to the principal resolver. In particular,
      // a bare account name is not equivalent to a missing account cookie.
      parts.push(name);
      continue;
    }
    const val = part.slice(separator + 1).trim();
    if (!cookieValue.test(val)) throw new InvalidCookieEnvelope();
    parts.push(`${name}=${val}`);
  }
  return parts;
}

// Use this only after establishing trusted viewer provenance. It reconciles
// transport representations; it neither authenticates the viewer nor picks
// a value for a duplicate cookie name.
export function normalizeLambdaV2CookieHeader(event) {
  const headers = event.headers ?? {};
  if (typeof headers !== 'object' || Array.isArray(headers)) throw new InvalidCookieEnvelope();
  let fromHeader;
  for (const name of Object.keys(headers)) {
    if (name.toLowerCase() !== 'cookie') continue;
    if (fromHeader !== undefined || typeof headers[name] !== 'string') throw new InvalidCookieEnvelope();
    fromHeader = headers[name];
  }

  const cookieArray = event.cookies === undefined ? [] : event.cookies;
  if (!Array.isArray(cookieArray) || cookieArray.length > maxCookieLength) throw new InvalidCookieEnvelope();
  const combined = splitCookieHeader(fromHeader ?? '');
  const unmatched = new Map();
  for (const part of combined) unmatched.set(part, (unmatched.get(part) ?? 0) + 1);

  let arrayLength = 0;
  for (const [index, line] of cookieArray.entries()) {
    if (typeof line !== 'string') throw new InvalidCookieEnvelope();
    arrayLength += line.length + (index === 0 ? 0 : 2);
    if (arrayLength > maxCookieLength) throw new InvalidCookieEnvelope();
    for (const part of splitCookieHeader(line)) {
      const count = unmatched.get(part) ?? 0;
      if (count) unmatched.set(part, count - 1);
      else combined.push(part);
    }
  }
  const result = combined.join('; ');
  if (result.length > maxCookieLength) throw new InvalidCookieEnvelope();
  return result;
}
