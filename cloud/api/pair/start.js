import { randomBytes } from 'node:crypto';
import { fail, json, method, readBody, setupError } from '../../lib/http.js';
import { startPairing } from '../../lib/pairing.js';
import { rateLimit } from '../../lib/redis.js';
import { validDeviceId, validDeviceToken } from '../../lib/updaters.js';

const ip = (req) => String(req.headers['x-forwarded-for'] ?? 'unknown').split(',')[0].trim().slice(0, 80);
const code = () => {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = randomBytes(12);
  const raw = [...bytes].map((x) => alphabet[x & 31]).join('');
  return `${raw.slice(0, 4)}-${raw.slice(4, 8)}-${raw.slice(8)}`;
};

export default async function handler(req, res) {
  if (!method(req, res, ['POST'])) return;
  try {
    if (await rateLimit(`pair-start:${ip(req)}`, 10, 60) > 10) return fail(res, 429, 'Too many pairing attempts. Try again in a minute.');
    const body = readBody(req, 4096);
    const { deviceId, deviceToken, attestationToken } = body;
    const deviceName = typeof body.deviceName === 'string' ? body.deviceName.trim().slice(0, 64) : 'Jarvis desktop';
    if (!validDeviceId(deviceId) || !validDeviceToken(deviceToken) || !validDeviceToken(attestationToken)) return fail(res, 400, 'The desktop pairing request is invalid.');
    const id = randomBytes(16).toString('hex');
    const pollToken = randomBytes(32).toString('base64url');
    let value;
    for (let i = 0; i < 3; i++) {
      value = code();
      if (await startPairing({ code: value, id, pollToken, deviceId, deviceToken, attestationToken, deviceName })) break;
      value = null;
    }
    if (!value) return fail(res, 503, 'Could not create a pairing code. Try again.');
    json(res, 201, { id, code: value, pollToken, expiresIn: 600 });
  } catch (err) { setupError(res, err); }
}
