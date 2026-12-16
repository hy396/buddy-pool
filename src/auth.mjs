import crypto from 'node:crypto';

export function safeEqual(a, b) {
  const ab = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  if (ab.length !== bb.length) return false;
  return crypto.timingSafeEqual(ab, bb);
}

/** Accepts API key from Authorization: Bearer or x-api-key (both used by Anthropic clients). */
export function isAuthorized(req, apiKey) {
  if (!apiKey) return true;
  const auth = req.headers['authorization'];
  const bearer = typeof auth === 'string' && auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
  const xkey = typeof req.headers['x-api-key'] === 'string' ? req.headers['x-api-key'] : '';
  return (typeCheck(bearer) && safeEqual(bearer, apiKey)) || (typeCheck(xkey) && safeEqual(xkey, apiKey));
}

function typeCheck(v) {
  return typeof v === 'string' && v.length > 0;
}
