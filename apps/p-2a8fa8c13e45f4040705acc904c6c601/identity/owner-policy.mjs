import { createHash } from 'node:crypto';

// Address equality is checked separately from the independently approved immutable subject.
// No gmail dot/plus canonicalization or alias linking is permitted.
export const OWNER_EMAIL_SHA = '66890ea4d6da0194804e94a5e62f0e46baed142f1db0a151b68253f2c6053073';
export const ownerEmailHash = (email) => createHash('sha256').update(email).digest('hex');
