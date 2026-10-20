import { hex, hmacSha256, sha256, utf8 } from './sha256';

/**
 * The SDK request signature, mirroring the worker's `verifySdkSignature`
 * (apps/worker/src/auth.ts) and every other DecTog SDK. Required on every
 * authenticated /api/v1 call:
 *
 *   x-dectog-timestamp: <unix seconds>
 *   x-dectog-signature: v1=<hex>
 *   v1 = HMAC-SHA256(apiKey, "<ts>.<sha256hex(rawBody)>")
 *
 * The MAC key is the API key itself. GET and DELETE sign the empty string.
 * The body sent must be exactly [rawBody]: build it first, then sign it.
 */
export function sdkSignatureHeaders(apiKey: string, rawBody: string, nowMs: number = Date.now()): Record<string, string> {
  const ts = Math.floor(nowMs / 1000).toString();
  const bodyHash = hex(sha256(utf8(rawBody)));
  const mac = hex(hmacSha256(utf8(apiKey), utf8(`${ts}.${bodyHash}`)));
  return { 'x-dectog-timestamp': ts, 'x-dectog-signature': `v1=${mac}` };
}
