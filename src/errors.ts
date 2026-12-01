/** What kind of failure a AdtoError is. */
export type AdtoErrorType = 'api' | 'network' | 'configuration' | 'linkResolution' | 'unknown';

/**
 * Every error the SDK throws or reports. API errors carry the server's
 * envelope, `{"error": {"code", "message", "request_id", ...}}`: `code` is
 * stable (`invalid_request`, `conflict`, `rate_limited`, …), `requestId`
 * finds the request in the server's logs. A network error keeps what the
 * request failed with as `cause`: the error `fetch` rejected with, such as
 * a `TypeError` when the phone has no connection (none when the SDK's own
 * timeout ended the request).
 */
export class AdtoError extends Error {
  readonly type: AdtoErrorType;
  /** The HTTP status of an API error. */
  readonly statusCode: number | null;
  /** The server's machine-readable reason of an API error. */
  readonly code: string | null;
  /** The server's request id; quote it when reporting a problem. */
  readonly requestId: string | null;
  /** Every field of the server's error object (e.g. `slug` on a 409), plus
   *  `retry_after_ms` when the server asked for a back-off. */
  readonly details: Readonly<Record<string, unknown>> | null;

  constructor(
    message: string,
    type: AdtoErrorType,
    options: {
      statusCode?: number | null;
      code?: string | null;
      requestId?: string | null;
      details?: Record<string, unknown> | null;
      cause?: unknown;
    } = {},
  ) {
    super(message);
    this.name = 'AdtoError';
    this.type = type;
    this.statusCode = options.statusCode ?? null;
    this.code = options.code ?? null;
    this.requestId = options.requestId ?? null;
    this.details = options.details ?? null;
    if (options.cause !== undefined) this.cause = options.cause;
  }

  /**
   * An API error from a non-success response. A body that is not the
   * envelope (a proxy's HTML page, an empty body) falls back to
   * [fallbackMessage] and the `x-request-id` header.
   */
  static fromResponse(input: {
    statusCode: number;
    body: string;
    fallbackMessage: string;
    headerRequestId?: string | null;
    extraDetails?: Record<string, unknown>;
  }): AdtoError {
    let error: Record<string, unknown> | null = null;
    try {
      const decoded = JSON.parse(input.body);
      if (decoded && typeof decoded === 'object' && decoded.error && typeof decoded.error === 'object' && !Array.isArray(decoded.error)) {
        error = decoded.error as Record<string, unknown>;
      }
    } catch {
      // not JSON
    }
    const message = typeof error?.message === 'string' ? error.message : input.fallbackMessage;
    return new AdtoError(message, 'api', {
      statusCode: input.statusCode,
      code: typeof error?.code === 'string' ? error.code : null,
      requestId: typeof error?.request_id === 'string' ? error.request_id : (input.headerRequestId ?? null),
      details: { ...(error ?? {}), ...(input.extraDetails ?? {}) },
    });
  }

  /** A network error, with what the request failed with as its `cause`. */
  static network(message: string, cause?: unknown): AdtoError {
    return new AdtoError(message, 'network', { cause });
  }

  static configuration(message: string): AdtoError {
    return new AdtoError(message, 'configuration');
  }

  static link(message: string): AdtoError {
    return new AdtoError(message, 'linkResolution');
  }

  override toString(): string {
    let s = `AdtoError: ${this.message}`;
    if (this.statusCode != null) s += ` (Status: ${this.statusCode}${this.code ? `, ${this.code}` : ''})`;
    if (this.requestId) s += ` [request ${this.requestId}]`;
    return s;
  }
}
