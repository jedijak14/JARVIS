import { fail, json, method, readBody, requireDevice, setupError } from '../../lib/http.js';
import { finishTask, taskForDevice } from '../../lib/tasks.js';
import { rateLimit } from '../../lib/redis.js';

export default async function handler(req, res) {
  if (!method(req, res, ['POST'])) return;
  try {
    const device = await requireDevice(req, res);
    if (!device) return;
    if (await rateLimit(`device-ack:${device.id}`, 60, 60) > 60) return fail(res, 429, 'Too many task updates. Try again shortly.');
    const body = readBody(req, 8000);
    const task = await taskForDevice(String(body.id ?? ''), device.id);
    if (!task || task.ownerId !== device.device.ownerId) return fail(res, 404, 'Task not found.');
    const ok = await finishTask(task, { token: String(body.leaseToken ?? ''), status: body.status, result: body.result, error: body.error });
    if (!ok) return fail(res, 409, 'This task lease expired.');
    return json(res, 200, { ok: true });
  } catch (err) { setupError(res, err); }
}
