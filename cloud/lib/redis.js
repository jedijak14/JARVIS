const redisUrl = () => process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL || '';
const redisToken = () => process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN || '';

export class RelaySetupError extends Error {
  constructor(message, status = 503) { super(message); this.name = 'RelaySetupError'; this.status = status; }
}

/** Minimal Upstash REST client; secrets stay server-side and never enter logs or API responses. */
export async function redis(...command) {
  const url = redisUrl(), token = redisToken();
  if (!url || !token) throw new RelaySetupError('Relay storage is not configured. Add an Upstash Redis REST URL and token to the Vercel project environment.');
  let parsed;
  try { parsed = new URL(url); } catch { throw new RelaySetupError('Relay storage configuration is invalid.'); }
  if (parsed.protocol !== 'https:') throw new RelaySetupError('Relay storage must use HTTPS.');
  let response;
  try {
    response = await fetch(parsed, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify(command.map((part) => String(part))),
      signal: AbortSignal.timeout(8_000),
    });
  } catch {
    throw new RelaySetupError('Relay storage could not be reached. Try again in a moment.');
  }
  let payload;
  try { payload = await response.json(); } catch { payload = null; }
  if (!response.ok || payload?.error) throw new RelaySetupError('Relay storage rejected the request. Check the Upstash connection in Vercel.');
  return payload?.result;
}

export const key = (...parts) => `jarvis-relay:v1:${parts.map((x) => String(x)).join(':')}`;
export const getJson = async (k) => {
  const value = await redis('GET', k);
  if (value == null) return null;
  try { return JSON.parse(value); } catch { return null; }
};
export const setJson = (k, value, ttlSeconds) => redis('SET', k, JSON.stringify(value), 'EX', ttlSeconds);
export const sha256 = async (value) => {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(value)));
  return [...new Uint8Array(digest)].map((x) => x.toString(16).padStart(2, '0')).join('');
};
export async function rateLimit(name, limit, seconds) {
  const script = "local n=redis.call('INCR',KEYS[1]); if n==1 then redis.call('EXPIRE',KEYS[1],ARGV[1]) end; return n";
  return Number(await redis('EVAL', script, 1, key('rate', name), seconds));
}
