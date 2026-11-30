/**
 * FBMIE — Open-Source Intelligence (OSINT) pivot link builders.
 *
 * Every flagged address is quoted as an exact phrase so investigators can
 * pivot from a screening hit straight into public search engines and X.
 */

export function xSearchUrl(address: string): string {
  const q = encodeURIComponent(`"${address}"`);
  return `https://x.com/search?q=${q}&src=typed_query&f=live`;
}

export function googleSearchUrl(address: string): string {
  const q = encodeURIComponent(`"${address}"`);
  return `https://www.google.com/search?q=${q}`;
}

export interface OsintPivot {
  x: string;
  google: string;
}

export function osintPivots(address: string): OsintPivot {
  return { x: xSearchUrl(address), google: googleSearchUrl(address) };
}
