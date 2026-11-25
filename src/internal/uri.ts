/**
 * A URI reader with the semantics the SDK's link rules were written
 * against (Dart's `Uri`, which the Flutter SDK uses): scheme and host
 * lowercased, the port apart from the host, path segments and query values
 * percent-decoded, `+` as a space in the query, the last value of a
 * repeated key winning. React Native's URL polyfill differs on several of
 * these, so the SDK carries this one. RFC 3986, appendix B.
 */
export type ParsedUri = {
  /** The input as given (trimmed). */
  readonly raw: string;
  /** Lowercase; '' when absent. */
  readonly scheme: string;
  /** Lowercase, without port or brackets; '' when absent. */
  readonly host: string;
  readonly port: number | null;
  /** The raw path, '' when absent. */
  readonly path: string;
  /** Decoded segments; a leading slash opens no empty segment. */
  readonly pathSegments: readonly string[];
  /** Decoded; the last value of a repeated key. */
  readonly queryParameters: Readonly<Record<string, string>>;
  /** Every value of each key, decoded. */
  readonly queryParametersAll: Readonly<Record<string, readonly string[]>>;
  /** The raw query without '?', '' when absent. */
  readonly query: string;
  /** The raw fragment without '#', '' when absent. */
  readonly fragment: string;
};

const URI_RE = /^(?:([^:/?#]+):)?(?:\/\/([^/?#]*))?([^?#]*)(?:\?([^#]*))?(?:#([\s\S]*))?$/;
const SCHEME_RE = /^[A-Za-z][A-Za-z0-9+.-]*$/;

function decode(component: string, plusIsSpace: boolean): string {
  const text = plusIsSpace ? component.replace(/\+/g, ' ') : component;
  try {
    return decodeURIComponent(text);
  } catch {
    // A stray '%' (not a valid escape): decode what can be decoded.
    return text.replace(/%[0-9A-Fa-f]{2}/g, (m) => {
      try {
        return decodeURIComponent(m);
      } catch {
        return m;
      }
    });
  }
}

/** The decoded `key=value` pairs of a raw query, in order, repeats kept: `+`
 *  is a space, an empty pair (`&&`) is skipped and a bad escape stays as
 *  written, as in `URLSearchParams`. */
export function queryPairs(query: string): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  for (const pair of query.split('&')) {
    if (!pair) continue;
    const eq = pair.indexOf('=');
    out.push(eq < 0 ? [decode(pair, true), ''] : [decode(pair.slice(0, eq), true), decode(pair.slice(eq + 1), true)]);
  }
  return out;
}

/** Null when [input] is not a URI at all. */
export function parseUri(input: string): ParsedUri | null {
  const raw = input.trim();
  const m = URI_RE.exec(raw);
  if (!m) return null;
  const scheme = m[1] ?? '';
  if (scheme && !SCHEME_RE.test(scheme)) return null;
  const authority = m[2] ?? '';
  const path = m[3] ?? '';
  const query = m[4] ?? '';
  const fragment = m[5] ?? '';

  let hostPort = authority.slice(authority.lastIndexOf('@') + 1);
  let port: number | null = null;
  let host: string;
  if (hostPort.startsWith('[')) {
    const end = hostPort.indexOf(']');
    host = end > 0 ? hostPort.slice(1, end) : hostPort;
    const rest = end > 0 ? hostPort.slice(end + 1) : '';
    if (rest.startsWith(':') && /^\d+$/.test(rest.slice(1))) port = Number(rest.slice(1));
  } else {
    const colon = hostPort.lastIndexOf(':');
    if (colon >= 0 && /^\d*$/.test(hostPort.slice(colon + 1))) {
      const p = hostPort.slice(colon + 1);
      port = p ? Number(p) : null;
      hostPort = hostPort.slice(0, colon);
    }
    host = decode(hostPort, false);
  }

  const trimmed = path.startsWith('/') ? path.slice(1) : path;
  const pathSegments = trimmed === '' ? [] : trimmed.split('/').map((s) => decode(s, false));

  const queryParameters: Record<string, string> = {};
  const queryParametersAll: Record<string, string[]> = {};
  if (query) {
    for (const element of query.split('&')) {
      if (!element) continue;
      const eq = element.indexOf('=');
      if (eq === 0) continue;
      const key = decode(eq < 0 ? element : element.slice(0, eq), true);
      const value = eq < 0 ? '' : decode(element.slice(eq + 1), true);
      queryParameters[key] = value;
      (queryParametersAll[key] ??= []).push(value);
    }
  }

  return {
    raw,
    scheme: scheme.toLowerCase(),
    host: host.toLowerCase(),
    port,
    path,
    pathSegments,
    queryParameters,
    queryParametersAll,
    query,
    fragment,
  };
}
