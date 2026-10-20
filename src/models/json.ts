/** Small readers for server JSON: a wrong type reads as null, never throws. */
export type Json = Record<string, unknown>;

export const isObject = (v: unknown): v is Json => v != null && typeof v === 'object' && !Array.isArray(v);
export const str = (j: Json, key: string): string | null => (typeof j[key] === 'string' ? (j[key] as string) : null);
export const nonEmpty = (j: Json, key: string): string | null => {
  const v = str(j, key);
  return v ? v : null;
};
export const bool = (j: Json, key: string): boolean | null => (typeof j[key] === 'boolean' ? (j[key] as boolean) : null);
export const int = (j: Json, key: string): number | null => {
  const v = j[key];
  if (typeof v === 'number' && Number.isFinite(v)) return Math.trunc(v);
  if (typeof v === 'string' && /^-?\d+$/.test(v.trim())) return Number(v.trim());
  return null;
};
export const date = (j: Json, key: string): Date | null => {
  const v = j[key];
  if (typeof v !== 'string') return null;
  const t = Date.parse(v);
  return Number.isFinite(t) ? new Date(t) : null;
};
export const obj = (j: Json, key: string): Json | null => (isObject(j[key]) ? (j[key] as Json) : null);
export const strings = (j: Json, key: string): string[] | null =>
  Array.isArray(j[key]) ? (j[key] as unknown[]).filter((x): x is string => typeof x === 'string') : null;

/** A required string; the server always sends it. */
export function req(j: Json, key: string): string {
  const v = j[key];
  if (typeof v !== 'string') throw new TypeError(`expected "${key}" to be a string`);
  return v;
}

/** A required timestamp. */
export function reqDate(j: Json, key: string): Date {
  const d = date(j, key);
  if (!d) throw new TypeError(`expected "${key}" to be a date`);
  return d;
}
