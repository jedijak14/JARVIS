import { createOrReuseSession, fail, json, method, originGuard, readBody, setupError } from '../../lib/http.js';
import { claimPair } from '../../lib/pairing.js';
import { rateLimit } from '../../lib/redis.js';
import { normalizePairCode } from '../../lib/updaters.js';

const ip = (req) => String(req.headers['x-forwarded-for'] ?? 'unknown').split(',')[0].trim().slice(0, 80);
export default async function handler(req, res) {
  if (!method(req, res, ['POST']) || !originGuard(req, res)) return;
  try {
    if (await rateLimit(`pair-claim:${ip(req)}`, 12, 60) > 12) return fail(res, 429, 'Too many attempts. Wait a minute, then try again.');
    const body = readBody(req, 2048);
    const code = normalizePairCode(body.code);
    if (!/^[A-HJ-NP-Z2-9]{12}$/.test(code)) return fail(res, 400, 'Enter the 12-character code shown in Jarvis.');
    const session = await createOrReuseSession(req, res);
    const result = await claimPair(code, session.ownerId);
    if (result === 'claimed') return json(res, 200, { ok: true, deviceName: 'Jarvis desktop' });
    if (result === 'used') return fail(res, 409, 'That pairing code has already been used. Start a new pairing in Jarvis.');
    if (result === 'device-exists') return fail(res, 409, 'That desktop is already paired. Remove its old pairing before trying again.');
    return fail(res, 410, 'That code expired. Start a new pairing in Jarvis.');
  } catch (err) { setupError(res, err); }
}
