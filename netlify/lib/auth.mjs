import { timingSafeEqual } from 'node:crypto';
export function same(a, b) {
  if (a == null || b == null) return false;
  // Trim both sides: a stray space or newline on either value must not fail
  // an otherwise-correct token (byte-exact compare caused repeated 401s).
  const x = Buffer.from(String(a).trim()), y = Buffer.from(String(b).trim());
  return x.length > 0 && x.length === y.length && timingSafeEqual(x, y);
}
export const json = (body, status = 200, extra = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-robots-tag': 'noindex', ...extra } });
