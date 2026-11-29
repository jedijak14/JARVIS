import { fail } from '../lib/http.js';
import artifact from '../lib/routes/artifact.js';
import auth from '../lib/routes/auth.js';
import chat from '../lib/routes/chat.js';
import deviceAck from '../lib/routes/device/ack.js';
import deviceHeartbeat from '../lib/routes/device/heartbeat.js';
import devicePoll from '../lib/routes/device/poll.js';
import devicePresence from '../lib/routes/device/presence.js';
import deviceUnpair from '../lib/routes/device/unpair.js';
import devices from '../lib/routes/devices.js';
import health from '../lib/routes/health.js';
import pairClaim from '../lib/routes/pair/claim.js';
import pairStart from '../lib/routes/pair/start.js';
import pairStatus from '../lib/routes/pair/status.js';
import tasks from '../lib/routes/tasks.js';

// One catch-all Vercel function keeps the optional Relay deploy within the Hobby plan's 12-function limit.
const routes = new Map([
  ['artifact', artifact],
  ['auth', auth],
  ['chat', chat],
  ['device/ack', deviceAck],
  ['device/heartbeat', deviceHeartbeat],
  ['device/poll', devicePoll],
  ['device/presence', devicePresence],
  ['device/unpair', deviceUnpair],
  ['devices', devices],
  ['health', health],
  ['pair/claim', pairClaim],
  ['pair/start', pairStart],
  ['pair/status', pairStatus],
  ['tasks', tasks],
]);

export default function handler(req, res) {
  const raw = req.query?.route;
  const segments = Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split('/') : [];
  const path = segments.map(String).filter(Boolean).join('/');
  const route = routes.get(path);
  if (!route) return fail(res, 404, 'Relay API route not found.');
  return route(req, res);
}
