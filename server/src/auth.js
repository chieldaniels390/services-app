import { createHmac, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { config } from './config.js';

export function hashPassword(password) {
  const salt = randomBytes(16).toString('hex');
  const hash = scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

export function verifyPassword(password, stored) {
  const [salt, hash] = stored.split(':');
  const expected = Buffer.from(hash, 'hex');
  const actual = scryptSync(password, salt, expected.length);
  return timingSafeEqual(expected, actual);
}

/** Keyed hash with the server's secret, for tokens and one-time codes. */
export const sign = (data) => createHmac('sha256', config.tokenSecret).update(data).digest('base64url');

export function createToken(user) {
  const payload = Buffer.from(JSON.stringify({
    sub: user.id,
    role: user.role,
    v: user.token_version ?? 0,
    exp: Math.floor(Date.now() / 1000) + config.tokenTtlSeconds,
  })).toString('base64url');
  return `${payload}.${sign(payload)}`;
}

/** Returns { sub, role, v } for a valid token, otherwise null. Check v with isCurrent: a password reset raises it. */
export function readToken(token) {
  if (typeof token !== 'string') return null;
  const [payload, signature] = token.split('.');
  if (!payload || !signature) return null;
  const expected = Buffer.from(sign(payload));
  const actual = Buffer.from(signature);
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return null;
  try {
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString());
    return claims.exp > Date.now() / 1000 ? claims : null;
  } catch {
    return null;
  }
}

/** False once the user's password has been reset since the token was issued. Tokens from before versions existed count as 0. */
export const isCurrent = (claims, user) => (claims.v ?? 0) === user.token_version;
