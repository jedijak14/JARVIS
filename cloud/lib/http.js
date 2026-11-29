import { randomBytes, timingSafeEqual } from 'node:crypto';
import { getJson, key, redis, sha256, setJson, RelaySetupError } from './redis.js';

export const SESSION_TTL = 60 * 60 * 24 * 30;
export const TASK_TTL = 60 * 60 * 24 * 30;
const COOKIE = '__Host-jarvis-relay';
const DEV_COOKIE = 'jarvis-relay';
const cookieName = () => process.env.NODE_ENV === 'production' ? COOKIE : DEV_COOKIE;

export function json(res, status, value, headers = {}) {
  res.statusCode = status;
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.setHeader('cache-control', 'no-store');
  for (const [name, value] of Object.entries(headers)) res.setHeader(name, value);
  res.end(JSON.stringify(value));
}
export function fail(res, status, error) { return json(res, status, { error }); }
export function method(req, res, allowed) {
  if (allowed.includes(req.method)) return true;
  res.setHeader('allow', allowed.join(', '));
  fail(res, 405, 'Method not allowed.');
  return false;
}
export function sameOrigin(req) {
  const origin = req.headers.origin;
  const host = String(req.headers.host || '').split(',')[0].trim().toLowerCase();
  if (!host) return false;
  if (!origin) return ['GET', 'HEAD', 'OPTIONS'].includes(req.method) && req.headers['sec-fetch-site'] !== 'cross-site';
  try {
    const source = new URL(origin);
    if (source.username || source.password || source.pathname !== '/' || source.search || source.hash) return false;
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(source.hostname.toLowerCase());
    if (source.protocol !== 'https:' && !(local && source.protocol === 'http:')) return false;
    return source.host.toLowerCase() === host;
  } catch { return false; }
}
export function originGuard(req, res) {
  if (sameOrigin(req)) return true;
  fail(res, 403, 'This request must come from the Jarvis Relay website.');
  return false;
}
export function readBody(req, maxBytes = 16_000) {
  const raw = req.body;
  if (raw == null) return {};
  if (typeof raw === 'object' && !Buffer.isBuffer(raw)) {
    if (Buffer.byteLength(JSON.stringify(raw)) > maxBytes) throw Object.assign(new Error('Request is too large.'), { status: 413 });
    return raw;
  }
  const text = Buffer.isBuffer(raw) ? raw.toString('utf8') : String(raw);
  if (Buffer.byteLength(text) > maxBytes) throw Object.assign(new Error('Request is too large.'), { status: 413 });
  try { const parsed = JSON.parse(text); return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}; }
  catch { throw Object.assign(new Error('Send valid JSON.'), { status: 400 }); }
}
function cookies(req) {
  return Object.fromEntries(String(req.headers.cookie ?? '').split(';').map((p) => {
    const i = p.indexOf('=');
    if (i < 0) return ['', ''];
    let value = p.slice(i + 1).trim();
    try { value = decodeURIComponent(value); } catch { return ['', '']; }
    return [p.slice(0, i).trim(), value];
  }).filter(([k]) => k));
}
export function setSessionCookie(res, token, clear = false) {
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  res.setHeader('Set-Cookie', `${cookieName()}=${clear ? '' : encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Strict${secure}; Max-Age=${clear ? 0 : SESSION_TTL}`);
}
export function clearSessionCookie(res) { setSessionCookie(res, '', true); }
export async function sessionFor(req) {
  const token = cookies(req)[cookieName()];
  if (!token || token.length > 200) return null;
  const session = await getJson(key('session', await sha256(token)));
  if (!session || !session.ownerId || session.expiresAt < Date.now()) return null;
  return { ...session, token };
}
export async function createOrReuseSession(req, res) {
  const existing = await sessionFor(req);
  if (existing) return existing;
  const token = randomBytes(32).toString('base64url');
  const session = { ownerId: randomBytes(16).toString('hex'), createdAt: Date.now(), expiresAt: Date.now() + SESSION_TTL * 1000 };
  await setJson(key('session', await sha256(token)), session, SESSION_TTL);
  setSessionCookie(res, token);
  return { ...session, token };
}
export async function ownerHasDevice(ownerId, deviceId) {
  const ids = await redis('SMEMBERS', key('owner-devices', ownerId));
  if (!Array.isArray(ids) || !ids.includes(String(deviceId))) return false;
  const device = await getJson(key('device', deviceId));
  return device?.ownerId === ownerId;
}
export async function requireSession(req, res) {
  if (!originGuard(req, res)) return null;
  const session = await sessionFor(req);
  if (!session) { fail(res, 401, 'Pair this browser with Jarvis to continue.'); return null; }
  const devices = await redis('SMEMBERS', key('owner-devices', session.ownerId));
  const active = Array.isArray(devices) ? await Promise.all(devices.map((id) => ownerHasDevice(session.ownerId, id))) : [];
  if (!active.some(Boolean)) { fail(res, 403, 'Pair a Jarvis desktop before using Relay.'); return null; }
  return session;
}
function constantEqual(a, b) {
  const left = Buffer.from(String(a ?? '')), right = Buffer.from(String(b ?? ''));
  return left.length === right.length && timingSafeEqual(left, right);
}
export async function requireDevice(req, res, { attestation = false } = {}) {
  const id = String(req.headers['x-jarvis-device-id'] ?? '').slice(0, 80);
  const auth = String(req.headers.authorization ?? '');
  const token = /^Bearer ([A-Za-z0-9_-]{30,100})$/.exec(auth)?.[1];
  if (!id || !token) { fail(res, 401, 'This desktop is not paired.'); return null; }
  const device = await getJson(key('device', id));
  if (!device || !constantEqual(device.tokenHash, await sha256(token))) { fail(res, 401, 'This desktop pairing has expired. Pair it again.'); return null; }
  if (attestation) {
    if (!device.attestationTokenHash) { fail(res, 428, 'This pairing needs to be refreshed before desktop lock checks can be used.'); return null; }
    const proof = String(req.headers['x-jarvis-device-attestation'] ?? '');
    if (!/^[A-Za-z0-9_-]{40,60}$/.test(proof) || !constantEqual(device.attestationTokenHash, await sha256(proof))) {
      fail(res, 401, 'Desktop lock attestation was rejected. Pair this computer again.'); return null;
    }
  }
  return { id, device, token };
}
export function newPairCode() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = randomBytes(12);
  let code = '';
  for (let i = 0; i < 12; i++) code += alphabet[bytes[i] & 31];
  return `${code.slice(0, 4)}-${code.slice(4, 8)}-${code.slice(8)}`;
}
export function setupError(res, err) {
  if (err instanceof RelaySetupError) return fail(res, err.status, err.message);
  const status = Number(err?.status) || 500;
  return fail(res, status, status >= 500 ? 'Jarvis Relay had a problem. Try again in a moment.' : String(err.message ?? 'Request failed.'));
}
