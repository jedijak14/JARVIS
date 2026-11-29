import { json } from '../lib/http.js';
import { redis } from '../lib/redis.js';

export default async function handler(_req, res) {
  let storageConfigured = false;
  try { await redis('PING'); storageConfigured = true; } catch {}
  json(res, 200, { ok: true, configured: storageConfigured, cloudModelConfigured: !!(process.env.NVIDIA_NIM_API_KEY || process.env.JARVIS_CLOUD_API_KEY) });
}
