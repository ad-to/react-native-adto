/**
 * How long the device id and hardware reads behind an install report may
 * take.
 *
 * On a slow Android phone the first launch is the busiest moment the app
 * has: with 1.5 s each, these reads timed out on about 2 % of real Android
 * installs, which then reached the server with no device id and no model.
 * On Android the install report already waits for the store's install
 * referrer, up to `referrerTimeoutMs`, and the reads run beside it, so giving
 * them the same time costs a normal launch nothing and lets a slow one
 * finish. iOS has no referrer to wait for and keeps `auxMs`.
 */
export function deviceReadTimeoutMs(isAndroid: boolean, auxMs: number, referrerTimeoutMs: number): number {
  return isAndroid && referrerTimeoutMs > auxMs ? referrerTimeoutMs : auxMs;
}
