import { fail, json, method, readBody, requireDevice, setupError } from '../../lib/http.js';
import { renewTaskLease, taskForDevice } from '../../lib/tasks.js';
import { rateLimit } from '../../lib/redis.js';

export default async function handler(req, res) {
  if (!method(req, res, ['POST'])) return;
  try {
    const device = await requireDevice(req, res);
    if (!device) return;
    if (await rateLimit(`device-heartbeat:${device.id}`, 60, 60) > 60) return fail(res, 429, 'Too many task heartbeats. Try again shortly.');
    const body = readBody(req, 2048);
    const task = await taskForDevice(String(body.id ?? ''), device.id);
    if (!task || task.ownerId !== device.device.ownerId) return fail(res, 404, 'Task not found.');
    const ok = await renewTaskLease(task, String(body.leaseToken ?? ''));
    if (!ok) return fail(res, 409, 'This task lease expired.');
    return json(res, 200, { ok: true, leaseUntil: task.leaseUntil });
  } catch (err) { setupError(res, err); }
}
