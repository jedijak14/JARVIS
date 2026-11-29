import { fail, json, method, readBody, setupError } from '../../lib/http.js';
import { pairStatus } from '../../lib/pairing.js';
import { rateLimit } from '../../lib/redis.js';

const ip = (req) => String(req.headers['x-forwarded-for'] ?? 'unknown').split(',')[0].trim().slice(0, 80);
export default async function handler(req, res) {
  if (!method(req, res, ['POST'])) return;
  try {
    if (await rateLimit(`pair-status:${ip(req)}`, 120, 60) > 120) return fail(res, 429, 'Too many status checks.');
    const body = readBody(req, 1024);
    const value = await pairStatus(String(body.id ?? ''), String(body.pollToken ?? ''));
    if (!value) return fail(res, 404, 'Pairing request expired or invalid. Start again in Jarvis.');
    return json(res, 200, value);
  } catch (err) { setupError(res, err); }
}
