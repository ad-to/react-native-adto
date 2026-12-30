/**
 * Whether reading the AdServices attribution token on this iOS version resets
 * the SKAdNetwork 4 conversion values the app has set before. Kochava and
 * Singular found it in August 2023; Apple says iOS 16.6 fixes it. Conversion
 * values of that kind exist from iOS 16.1. A version that could not be read
 * counts as one that does.
 */
export function attributionTokenResetsConversionValues(osVersion: string | null): boolean {
  const m = /^(\d+)(?:\.(\d+))?(?:\.\d+)*$/.exec(osVersion?.trim() ?? '');
  if (!m) return true;
  if (m[1] !== '16') return false;
  return m[2] == null || (Number(m[2]) >= 1 && Number(m[2]) < 6);
}
