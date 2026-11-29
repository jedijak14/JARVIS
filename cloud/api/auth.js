import { clearSessionCookie, createOrReuseSession, json, method, originGuard, sessionFor, setupError } from '../lib/http.js';
import { getJson, key, redis, sha256 } from '../lib/redis.js';

export default async function handler(req, res) {
  if (!method(req, res, ['GET', 'DELETE']) || !originGuard(req, res)) return;
  try {
    if (req.method === 'DELETE') {
      clearSessionCookie(res);
      const session = await sessionFor(req);
      if (session) await redis('DEL', key('session', await sha256(session.token)));
      return json(res, 200, { ok: true });
    }
    const session = await createOrReuseSession(req, res);
    const devices = await redis('SMEMBERS', key('owner-devices', session.ownerId));
    const active = Array.isArray(devices) ? await Promise.all(devices.map(async (id) => (await getJson(key('device', id)))?.ownerId === session.ownerId)) : [];
    return json(res, 200, { ok: true, paired: active.some(Boolean) });
  } catch (err) { setupError(res, err); }
}
