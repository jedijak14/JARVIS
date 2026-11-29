import { fail, json, method, readBody, requireSession, setupError } from '../lib/http.js';
import { getJson, key, redis } from '../lib/redis.js';
import { revokeDevice } from '../lib/tasks.js';

export default async function handler(req, res) {
  if (!method(req, res, ['GET', 'POST'])) return;
  try {
    const session = await requireSession(req, res);
    if (!session) return;
    if (req.method === 'GET') {
      const ids = await redis('SMEMBERS', key('owner-devices', session.ownerId));
      const devices = await Promise.all((Array.isArray(ids) ? ids : []).map(async (id) => {
        const device = await getJson(key('device', id));
        return device?.ownerId === session.ownerId ? { id, name: device.name, createdAt: device.createdAt, lastSeenAt: device.lastSeenAt } : null;
      }));
      return json(res, 200, { devices: devices.filter(Boolean) });
    }
    const body = readBody(req, 1024);
    const id = String(body.deviceId ?? '');
    if (!/^[a-f0-9]{32}$/.test(id)) return fail(res, 400, 'The desktop id is invalid.');
    const device = await getJson(key('device', id));
    if (device?.ownerId !== session.ownerId) return fail(res, 404, 'Desktop not found.');
    await revokeDevice(session.ownerId, id);
    return json(res, 200, { ok: true });
  } catch (err) { setupError(res, err); }
}
