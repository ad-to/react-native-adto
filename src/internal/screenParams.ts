/** Longest string a screen view's params keep. */
export const MAX_SCREEN_PARAM_LENGTH = 256;
/** Longest screen name the server stores (`event_name`). */
export const MAX_SCREEN_NAME_LENGTH = 200;

/**
 * The params a screen view may carry: strings (cut to 256 characters),
 * finite numbers and booleans; anything else is dropped, and with [allow]
 * only those keys are kept. Null when nothing is left.
 */
export function screenParams(
  params: Record<string, unknown> | null | undefined,
  allow?: ReadonlySet<string> | readonly string[],
): Record<string, string | number | boolean> | null {
  if (params == null || typeof params !== 'object') return null;
  const allowed = allow == null ? null : new Set(allow);
  const out: Record<string, string | number | boolean> = {};
  for (const [key, value] of Object.entries(params)) {
    if (allowed && !allowed.has(key)) continue;
    if (typeof value === 'string') out[key] = value.length > MAX_SCREEN_PARAM_LENGTH ? sliceChars(value, MAX_SCREEN_PARAM_LENGTH) : value;
    else if (typeof value === 'boolean') out[key] = value;
    else if (typeof value === 'number' && Number.isFinite(value)) out[key] = value;
  }
  return Object.keys(out).length ? out : null;
}

/** The first [n] UTF-16 code units, never splitting a surrogate pair. */
export function sliceChars(value: string, n: number): string {
  let cut = value.slice(0, n);
  const last = cut.charCodeAt(cut.length - 1);
  if (last >= 0xd800 && last <= 0xdbff) cut = cut.slice(0, -1);
  return cut;
}
