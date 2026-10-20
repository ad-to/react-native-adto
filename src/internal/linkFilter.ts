import type { ParsedUri } from './uri';

/**
 * Sensitive-URL filter for the link-open path. A URL that opens the app is
 * reported as a click and emitted to the app; OAuth and social-login
 * callbacks must never travel that way (Branch's BNCURLFilter skips `fb<app
 * id>:`, `li<id>:`, `pdk<id>:`, `twitterkit-…` and Google Sign-In's
 * `com.googleusercontent.apps.<id>-…` schemes plus anything carrying an
 * OAuth token). Such URLs are neither reported nor emitted.
 */
const SENSITIVE_SCHEMES = [/^fb\d+$/i, /^li\d+$/i, /^pdk\d+$/i, /^twitterkit-/i, /^com\.googleusercontent\.apps\.\d+-/i, /oauth/i];
const SENSITIVE_KEYS = new Set(['access_token', 'id_token', 'oauth_token']);

/** True when [uri] looks like an auth callback rather than a link open. */
export function isSensitiveUrl(uri: ParsedUri): boolean {
  const scheme = uri.scheme;
  if (scheme && scheme !== 'http' && scheme !== 'https' && SENSITIVE_SCHEMES.some((p) => p.test(scheme))) return true;
  if (Object.keys(uri.queryParametersAll).some((k) => SENSITIVE_KEYS.has(k.toLowerCase()))) return true;
  // Tokens can also ride the fragment (implicit OAuth flows).
  if (uri.fragment) {
    for (const k of SENSITIVE_KEYS) {
      if (new RegExp(`(^|[&?])${k}=`).test(uri.fragment)) return true;
    }
  }
  return false;
}
