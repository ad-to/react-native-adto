import { native } from './native';

/**
 * An RFC 4122 v4 id: the platform's own generator when present (the native
 * module, or `crypto.randomUUID`), else one from `crypto.getRandomValues`,
 * else Math.random. Only idempotency keys and per-event ids use it; none is
 * a secret.
 */
export function uuidV4(): string {
  const fromNative = native.randomUUID();
  if (fromNative && /^[0-9a-f-]{36}$/i.test(fromNative)) return fromNative.toLowerCase();
  const c = (globalThis as { crypto?: { randomUUID?: () => string; getRandomValues?: (a: Uint8Array) => Uint8Array } }).crypto;
  if (typeof c?.randomUUID === 'function') return c.randomUUID();
  const b = new Uint8Array(16);
  if (typeof c?.getRandomValues === 'function') c.getRandomValues(b);
  else for (let i = 0; i < 16; i++) b[i] = Math.floor(Math.random() * 256);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
