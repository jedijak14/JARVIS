import { randomBytes } from 'node:crypto';
import { fail, json, method, readBody, requireSession, setupError } from '../lib/http.js';
import { enqueueTask } from '../lib/tasks.js';
import { getJson, key, rateLimit, redis } from '../lib/redis.js';

export default async function handler(req, res) {
  if (!method(req, res, ['GET', 'POST'])) return;
  try {
    const session = await requireSession(req, res);
    if (!session) return;
    if (req.method === 'GET') {
      const ids = await redis('LRANGE', key('owner-tasks', session.ownerId), 0, 49);
      const tasks = await Promise.all((Array.isArray(ids) ? ids : []).map((id) => getJson(key('task', id))));
      return json(res, 200, { tasks: tasks.filter((t) => t?.ownerId === session.ownerId).map(({ leaseToken: _leaseToken, ownerId: _ownerId, ...t }) => t) });
    }
    const body = readBody(req, 8000);
    const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';
    if (!prompt || prompt.length > 4000) return fail(res, 400, 'Write a task between 1 and 4,000 characters.');
    if (await rateLimit(`tasks:${session.ownerId}`, 10, 60) > 10) return fail(res, 429, 'Too many queued tasks. Try again in a minute.');
    const devices = await redis('SMEMBERS', key('owner-devices', session.ownerId));
    if (!Array.isArray(devices) || !devices.length) return fail(res, 409, 'Pair Jarvis with a desktop first.');
    const deviceId = String(body.deviceId || devices[0]);
    if (!devices.includes(deviceId)) return fail(res, 404, 'That desktop is not paired with this account.');
    const device = await getJson(key('device', deviceId));
    if (device?.ownerId !== session.ownerId) return fail(res, 404, 'That desktop is not paired with this account.');
    const id = randomBytes(16).toString('hex');
    const task = await enqueueTask({ id, ownerId: session.ownerId, deviceId, prompt });
    await redis('LPUSH', key('owner-tasks', session.ownerId), id);
    await redis('LTRIM', key('owner-tasks', session.ownerId), 0, 49);
    await redis('EXPIRE', key('owner-tasks', session.ownerId), 60 * 60 * 24 * 30);
    const { prompt: _prompt, ownerId: _ownerId, ...publicTask } = task;
    return json(res, 202, { task: publicTask });
  } catch (err) { setupError(res, err); }
}
