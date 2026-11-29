import { randomBytes } from 'node:crypto';
import { fail, json, method, requireDevice, setupError } from '../../lib/http.js';
import { claimTasks } from '../../lib/tasks.js';
import { rateLimit } from '../../lib/redis.js';

export default async function handler(req, res) {
  if (!method(req, res, ['POST'])) return;
  try {
    const device = await requireDevice(req, res, { attestation: true });
    if (!device) return;
    if (await rateLimit(`device-poll:${device.id}`, 60, 60) > 60) return fail(res, 429, 'Too many Relay polls. Try again shortly.');
    const tokens = [randomBytes(32).toString('base64url')];
    const result = await claimTasks(device.id, tokens);
    if (result.revoked) return fail(res, 401, 'This desktop pairing has been revoked. Pair it again.');
    if (result.locked) return fail(res, 423, 'The desktop session is locked or its unlock attestation has expired. Unlock Relay again.');
    return json(res, 200, { now: Date.now(), tasks: result.tasks.map(({ ownerId, ...task }) => task) });
  } catch (err) { setupError(res, err); }
}
