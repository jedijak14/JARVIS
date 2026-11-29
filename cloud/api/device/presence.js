import { fail, json, method, readBody, requireDevice, setupError } from '../../lib/http.js';
import { PRESENCE_LEASE_MS, updateDevicePresence } from '../../lib/tasks.js';
import { rateLimit } from '../../lib/redis.js';

export default async function handler(req, res) {
  if (!method(req, res, ['POST'])) return;
  try {
    const device = await requireDevice(req, res, { attestation: true });
    if (!device) return;
    if (await rateLimit(`device-presence:${device.id}`, 30, 60) > 30) return fail(res, 429, 'Too many desktop lock-state updates. Try again shortly.');
    const body = readBody(req, 1024);
    const state = body.state;
    const version = body.version;
    if (!['locked', 'unlocked'].includes(state) || !Number.isSafeInteger(version) || version < 0) return fail(res, 400, 'The desktop lock-state update is invalid.');
    const result = await updateDevicePresence(device.id, { state, version });
    if (result === 0) return fail(res, 401, 'This desktop pairing has been revoked. Pair it again.');
    if (result < 0) return fail(res, 409, 'This desktop lock-state update is out of date.');
    return json(res, 200, { ok: true, state, version, expiresAt: Date.now() + PRESENCE_LEASE_MS });
  } catch (err) { setupError(res, err); }
}
