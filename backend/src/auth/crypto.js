import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const derive = promisify(scrypt);
const options = { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 };
const prefix = 'scrypt-v1';
const dummyHash = `${prefix}$${Buffer.alloc(16).toString('hex')}$${Buffer.alloc(32).toString('hex')}`;

export async function hashPassword(password) {
  const salt = randomBytes(16);
  const hash = await derive(password.normalize('NFC'), salt, 32, options);
  return `${prefix}$${salt.toString('hex')}$${hash.toString('hex')}`;
}

export async function verifyPassword(password, savedHash) {
  const valid = /^scrypt-v1\$[0-9a-f]{32}\$[0-9a-f]{64}$/.test(savedHash ?? '');
  const [, salt, expected] = (valid ? savedHash : dummyHash).split('$');
  const actual = await derive(password.normalize('NFC'), Buffer.from(salt, 'hex'), 32, options);
  return timingSafeEqual(actual, Buffer.from(expected, 'hex')) && valid;
}

export const tokenPattern = '^[A-Za-z0-9_-]{43}$';
export const createToken = () => randomBytes(32).toString('base64url');
export const tokenDigest = token => createHash('sha256').update(token).digest();
