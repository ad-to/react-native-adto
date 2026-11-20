import { AdtoError } from '../errors';
import { TimeoutError } from './referrers';

/**
 * Why an install registration try failed, as the next try reports it in
 * `previous_error` (the server's API_CONTRACT.md):
 *
 * - `timeout`: no answer within the deadline
 * - `dns`: the host name lookup failed, usually no connection at all
 * - `tls`: the secure connection (handshake or certificate) failed
 * - `connection`: any other connection error (refused, reset, unreachable)
 * - `http_<status>` or `http_<status>:<code>`: the server refused it, with
 *   the error envelope's code when there was one
 * - `interrupted`: the try never finished; the app was closed first
 *   (InstallStateStore sets it)
 * - `other`: anything else
 *
 * React Native's fetch rejects with "Network request failed" whatever went
 * wrong, so a failed connection is mostly `connection`: `dns` and `tls` come
 * only from a fetch whose error names the cause. A reason is a short word the
 * server can store, never an error's text.
 */
export function installFailureReason(error: unknown): string {
  if (error instanceof AdtoError) {
    if (error.statusCode != null) return httpReason(error.statusCode, error.code);
    return reasonFromText(error.message);
  }
  if (error instanceof TimeoutError) return 'timeout';
  return reasonFromText(errorText(error));
}

/** The reason to send for a stored [lastError]. This SDK stores the reason
 *  itself; an older one stored the error's text, which reads the same way.
 *  Null when nothing was stored. */
export function previousErrorForWire(lastError: string | null | undefined): string | null {
  if (!lastError) return null;
  if (REASONS.has(lastError) || HTTP_REASON_RE.test(lastError)) return lastError;
  const status = STORED_STATUS_RE.exec(lastError);
  if (status) return httpReason(Number(status[1]), status[2] ?? null);
  return reasonFromText(lastError);
}

/** Whether a try that failed for [reason] may work in a minute, so the same
 *  session tries again. A refusal the same request would meet again (a 4xx
 *  other than 408 and 429) waits for the next launch, so a refused device
 *  does not hammer the server. */
export function isTransientInstallFailure(reason: string): boolean {
  const http = HTTP_REASON_RE.exec(reason);
  if (http) {
    const status = Number(http[1]);
    return status >= 500 || status === 408 || status === 429;
  }
  return reason !== 'other';
}

/** Whether [reason] is a failure a working connection may fix (no
 *  connection, a timeout, an app closed mid-try), as opposed to a server that
 *  answered. The app coming back, or an event batch that went through, starts
 *  the first kind again at once; a server's refusal keeps its own back-off,
 *  or every waiting phone would retry a failing server. */
export function isTransportFailure(reason: string): boolean {
  return TRANSPORT_REASONS.has(reason);
}

const TRANSPORT_REASONS = new Set(['timeout', 'dns', 'tls', 'connection', 'interrupted']);
const REASONS = new Set(['timeout', 'dns', 'tls', 'connection', 'interrupted', 'other']);
const HTTP_REASON_RE = /^http_(\d{3})(?::[a-z0-9_.-]{1,40})?$/;
const CODE_RE = /^[a-z0-9_.-]{1,40}$/;
/** `AdtoError.toString()`'s "(Status: 401, stale_timestamp)". */
const STORED_STATUS_RE = /\(Status: (\d{3})(?:, ([^)\s]+))?\)/;

function httpReason(status: number, code: string | null): string {
  return code != null && CODE_RE.test(code) ? `http_${status}:${code}` : `http_${status}`;
}

/** No answer in time: the SDK's own deadline ("request timed out"), React
 *  Native's ("Network request timed out"), an aborted fetch (the SDK aborts
 *  one only at its deadline), the native stacks' and the Flutter SDK's. */
const TIMEOUT_RE = /timed ?out|timeout|aborterror|\baborted\b/i;
/** OkHttp, URLSession, Node and the Flutter SDK naming a failed lookup. */
const DNS_RE =
  /failed host lookup|no address associated with hostname|nodename nor servname|unable to resolve host|unknownhostexception|hostname could not be found|could not resolve host|\bdns\b|enotfound|eai_again|getaddrinfo/i;
/** A failed handshake, a certificate that does not verify. */
const TLS_RE = /ssl|tls|handshake|certificate|cert_|certpath|secure connection/i;
/** Every other failed request: the SDK wraps each fetch failure as "Network
 *  error: …", so this is what a fetch that names no cause ends as. A 2xx the
 *  SDK cannot read ("not JSON": a captive portal's page) counts here too, as
 *  in the Flutter SDK. */
const CONNECTION_RE =
  /network|socket|connect|clientexception|httpexception|failed to fetch|fetch failed|load failed|offline|econnre|enetunreach|ehostunreach|epipe|not json/i;

/** A transport failure, from its text. */
function reasonFromText(text: string): string {
  if (TIMEOUT_RE.test(text)) return 'timeout';
  if (DNS_RE.test(text)) return 'dns';
  if (TLS_RE.test(text)) return 'tls';
  if (CONNECTION_RE.test(text)) return 'connection';
  return 'other';
}

/** An error's name and message; String() alone can throw. */
function errorText(error: unknown): string {
  try {
    return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  } catch {
    return '';
  }
}
