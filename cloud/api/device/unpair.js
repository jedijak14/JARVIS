import { json, method, requireDevice, setupError } from '../../lib/http.js';
import { revokeDevice } from '../../lib/tasks.js';

export default async function handler(req, res) {
  if (!method(req, res, ['POST'])) return;
  try {
    const device = await requireDevice(req, res);
    if (!device) return;
    await revokeDevice(device.device.ownerId, device.id);
    return json(res, 200, { ok: true });
  } catch (err) { setupError(res, err); }
}
