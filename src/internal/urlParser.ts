import type { ParsedUri } from './uri';

/** A DecTog link named by a URL. */
export type LinkRef = { username: string; slug: string };

const LINK_TAG_RE = /^([A-Za-z0-9][A-Za-z0-9._-]*)\/([A-Za-z0-9_-]{1,128})$/;

/** `dtg_l=<username>/<slug>` (query-decoded, so `%2F` arrives as `/`). */
function parseLinkTag(value: string): LinkRef | null {
  const m = LINK_TAG_RE.exec(value.trim());
  return m ? { username: m[1], slug: m[2] } : null;
}

function hostOf(url: string): string {
  const m = /^[A-Za-z][A-Za-z0-9+.-]*:\/\/([^/?#]*)/.exec(url.trim());
  const authority = m ? m[1].slice(m[1].lastIndexOf('@') + 1) : '';
  return authority
    .replace(/:\d*$/, '')
    .replace(/^\[|\]$/g, '')
    .toLowerCase();
}

/**
 * The link a URL names, or null when it is not a DecTog link. The same
 * rules in every DecTog SDK, held to `test/fixtures/url-cases.json`:
 *
 *  - `https://<username>.<linkRoot>/<slug>`: subdomain mode (the link root
 *    defaults to the API host);
 *  - `<baseHost>/r/<username>/<slug>`: path mode on the API host;
 *  - `https://localhost:3000?user=<username>/<slug>`: development;
 *  - `<scheme>://<anything>?…dtg_l=<username>/<slug>`: a custom scheme names
 *    its link in `dtg_l`, never by its shape, so an app route like
 *    `myapp://products/42` is not taken for a link;
 *  - `dectog://<username>/<slug>`: the development scheme, untagged;
 *  - `<customDomain>/<slug>` or `<customDomain>/r/<username>/<slug>` for the
 *    account's custom link domains, with [username] the account's
 *    own ('' until the server named it).
 */
export function parseDectogUrl(
  uri: ParsedUri,
  baseUrl: string,
  options: { linkRootDomain?: string | null; linkDomains?: readonly string[]; username?: string | null } = {},
): LinkRef | null {
  const host = uri.host;
  const segments = uri.pathSegments;

  // Development URL: localhost:3000?user=username/slug
  if (host.includes('localhost') && 'user' in uri.queryParameters) {
    const parts = uri.queryParameters.user.split('/');
    if (parts.length !== 2) return null;
    return { username: parts[0], slug: parts[1] };
  }

  // Custom scheme: the link is named by dtg_l, never by the URI's shape.
  if (uri.scheme !== 'http' && uri.scheme !== 'https') {
    const tagged = uri.queryParameters.dtg_l;
    if (tagged !== undefined) return parseLinkTag(tagged);
    // Development convenience only: dectog://username/slug, no tag.
    if (uri.scheme === 'dectog' && host !== '' && segments.length > 0) {
      return { username: host, slug: segments[0] };
    }
    return null;
  }

  const baseHost = hostOf(baseUrl);
  const linkRoot = options.linkRootDomain ? options.linkRootDomain.toLowerCase() : baseHost;

  // The account's custom link domain. Hosts that are the API host or
  // under the link root are not custom domains, whatever the list says.
  const custom = (options.linkDomains ?? [])
    .map((d) => d.trim().toLowerCase().replace(/[.]+$/, ''))
    .filter((d) => d !== '' && d !== baseHost && !d.endsWith(`.${linkRoot}`));
  if (custom.includes(host)) {
    if (segments.length >= 3 && segments[0] === 'r') return { username: segments[1], slug: segments[2] };
    if (segments.length === 0) return null;
    return { username: options.username ?? '', slug: segments[0] };
  }

  // Subdomain mode: username.<linkRoot>/slug
  if (host !== baseHost && host.endsWith(`.${linkRoot}`)) {
    const username = host.slice(0, host.length - linkRoot.length - 1);
    if (username === '' || username.includes('.') || segments.length === 0) return null;
    return { username, slug: segments[0] };
  }

  // Path mode on the backend host: only the explicit /r/<u>/<s> form.
  if (host === baseHost && segments.length >= 3 && segments[0] === 'r') {
    return { username: segments[1], slug: segments[2] };
  }
  return null;
}
