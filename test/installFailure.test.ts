import { AdtoError } from '../src/errors';
import { installFailureReason, isTransientInstallFailure, isTransportFailure, previousErrorForWire } from '../src/internal/installFailure';
import { TimeoutError } from '../src/internal/referrers';

/**
 * Why an install try failed, as the next try reports it in `previous_error`.
 * The server stores only `[a-z0-9_:.-]{1,64}`, so a reason is a short word,
 * never an error's text. Mirrors flutter_adto's test/install_failure_test.dart;
 * the texts are React Native's (its fetch says "Network request failed" and
 * nothing more), the native HTTP stacks' and the Flutter SDK's.
 */
describe('installFailureReason', () => {
  it('a request that got no answer in time timed out', () => {
    expect(installFailureReason(AdtoError.network('Failed to log app install: request timed out'))).toBe('timeout');
    expect(installFailureReason(new TimeoutError())).toBe('timeout');
    // React Native's fetch, aborted at the SDK's deadline or timed out by the platform.
    expect(installFailureReason(AdtoError.network('Network error: Aborted'))).toBe('timeout');
    expect(installFailureReason(AdtoError.network('Network error: Network request timed out'))).toBe('timeout');
    expect(installFailureReason(Object.assign(new Error('Aborted'), { name: 'AbortError' }))).toBe('timeout');
  });

  it('a failed host lookup is dns: usually no connection at all', () => {
    expect(
      installFailureReason(AdtoError.network('Network error: Unable to resolve host "api.adto.app": No address associated with hostname')),
    ).toBe('dns');
    expect(installFailureReason(AdtoError.network('Network error: A server with the specified hostname could not be found.'))).toBe('dns');
    expect(
      installFailureReason(
        AdtoError.network(
          "Network error: ClientException with SocketException: Failed host lookup: 'api.adto.app' (OS Error: nodename nor servname provided, or not known, errno = 8)",
        ),
      ),
    ).toBe('dns');
  });

  it('a failed handshake or certificate is tls', () => {
    expect(installFailureReason(AdtoError.network('Network error: javax.net.ssl.SSLHandshakeException: Chain validation failed'))).toBe(
      'tls',
    );
    expect(
      installFailureReason(
        AdtoError.network('Network error: An SSL error has occurred and a secure connection to the server cannot be made.'),
      ),
    ).toBe('tls');
    expect(
      installFailureReason(
        AdtoError.network(
          'Network error: HandshakeException: Handshake error in client (OS Error: CERTIFICATE_VERIFY_FAILED: unable to get local issuer certificate(handshake.cc:393))',
        ),
      ),
    ).toBe('tls');
  });

  it("any other transport failure is connection, React Native's bare fetch failure among them", () => {
    expect(installFailureReason(AdtoError.network('Network error: Network request failed'))).toBe('connection');
    expect(installFailureReason(new TypeError('Network request failed'))).toBe('connection');
    expect(
      installFailureReason(AdtoError.network('Network error: java.net.ConnectException: Failed to connect to api.adto.app/10.0.0.1:443')),
    ).toBe('connection');
    // A 2xx the SDK could not read (a captive portal's page), as the Flutter SDK counts it.
    expect(installFailureReason(AdtoError.network('Failed to log app install: the server answered something that is not JSON'))).toBe(
      'connection',
    );
    expect(
      installFailureReason(AdtoError.network("Network error while logging app install: TypeError: Cannot read property 'matched' of null")),
    ).toBe('connection');
  });

  it("a server's refusal is its status and its error code", () => {
    expect(
      installFailureReason(
        AdtoError.fromResponse({
          statusCode: 401,
          body: '{"error":{"code":"stale_timestamp","message":"SDK request timestamp is stale or invalid","request_id":"r1"}}',
          fallbackMessage: 'Failed to log app install (HTTP 401)',
        }),
      ),
    ).toBe('http_401:stale_timestamp');
    // A proxy's page has no code.
    expect(
      installFailureReason(
        AdtoError.fromResponse({
          statusCode: 503,
          body: '<html>Service Unavailable</html>',
          fallbackMessage: 'Failed to log app install (HTTP 503)',
        }),
      ),
    ).toBe('http_503');
    // A code that is not a plain word is left out, never sent.
    expect(installFailureReason(new AdtoError('x', 'api', { statusCode: 400, code: 'Bad Request!' }))).toBe('http_400');
  });

  it('anything else is other', () => {
    expect(installFailureReason(new SyntaxError('JSON Parse error: Unexpected character: <'))).toBe('other');
    expect(installFailureReason(new Error('boom'))).toBe('other');
    expect(installFailureReason(null)).toBe('other');
  });
});

describe('previousErrorForWire', () => {
  it('a reason this SDK stored goes as it is', () => {
    for (const reason of ['timeout', 'dns', 'tls', 'connection', 'interrupted', 'other', 'http_503', 'http_401:stale_timestamp']) {
      expect(previousErrorForWire(reason)).toBe(reason);
    }
  });

  it('the error text an older SDK stored is read the same way', () => {
    expect(previousErrorForWire('AdtoError: Failed to log app install: request timed out')).toBe('timeout');
    expect(previousErrorForWire('AdtoError: Network error: Network request failed')).toBe('connection');
    expect(previousErrorForWire('AdtoError: SDK request timestamp is stale or invalid (Status: 401, stale_timestamp) [request r1]')).toBe(
      'http_401:stale_timestamp',
    );
    expect(previousErrorForWire('AdtoError: Bad gateway (Status: 502)')).toBe('http_502');
    expect(
      previousErrorForWire(
        "AdtoError: Network error: ClientException with SocketException: Failed host lookup: 'api.adto.app' (OS Error: No address associated with hostname, errno = 7)",
      ),
    ).toBe('dns');
  });

  it('nothing stored sends nothing', () => {
    expect(previousErrorForWire(null)).toBeNull();
    expect(previousErrorForWire('')).toBeNull();
  });
});

describe('isTransportFailure', () => {
  it('no connection, a timeout or a closed app: a working connection may fix it', () => {
    const reasons = ['timeout', 'dns', 'tls', 'connection', 'interrupted'];
    expect(reasons.filter((r) => !isTransportFailure(r))).toEqual([]);
  });

  it('a server that answered keeps its own back-off', () => {
    const reasons = ['http_503', 'http_429', 'http_408', 'other'];
    expect(reasons.filter((r) => isTransportFailure(r))).toEqual([]);
  });
});

describe('isTransientInstallFailure', () => {
  it('a try that may work in a minute is retried in the same session', () => {
    const reasons = ['timeout', 'dns', 'tls', 'connection', 'interrupted', 'http_500', 'http_503', 'http_408', 'http_429'];
    expect(reasons.filter((r) => !isTransientInstallFailure(r))).toEqual([]);
  });

  it('a refusal that the same request meets again waits for the next launch', () => {
    const reasons = ['http_400', 'http_401:stale_timestamp', 'http_403', 'http_413', 'other'];
    expect(reasons.filter((r) => isTransientInstallFailure(r))).toEqual([]);
  });
});
