import { timingSafeEqual } from 'node:crypto';
import { getJson, key, redis, setJson, sha256 } from './redis.js';

const PAIR_TTL = 10 * 60;
const DEVICE_TTL = 60 * 60 * 24 * 365;
const CLAIM_SCRIPT = `
local raw = redis.call('GET', KEYS[2])
if not raw then return 0 end
local pair = cjson.decode(raw)
if pair.status ~= 'pending' then return -1 end
if redis.call('EXISTS', KEYS[3]) == 1 then return -2 end
pair.status = 'claimed'
pair.ownerId = ARGV[1]
pair.claimedAt = tonumber(ARGV[2])
local device = cjson.encode({ ownerId = ARGV[1], tokenHash = pair.deviceTokenHash, attestationTokenHash = pair.deviceAttestationTokenHash, name = pair.deviceName, createdAt = tonumber(ARGV[2]), lastSeenAt = tonumber(ARGV[2]) })
redis.call('SET', KEYS[3], device, 'EX', tonumber(ARGV[3]))
redis.call('SADD', KEYS[4], pair.deviceId)
redis.call('EXPIRE', KEYS[4], tonumber(ARGV[3]))
redis.call('SET', KEYS[2], cjson.encode(pair), 'EX', tonumber(ARGV[4]))
redis.call('DEL', KEYS[1])
return 1
`;

export async function startPairing({ code, id, pollToken, deviceId, deviceToken, attestationToken, deviceName }) {
  const codeHash = await sha256(String(code).replace(/[^A-Za-z0-9]/g, '').toUpperCase());
  const pair = {
    id, status: 'pending', deviceId, deviceName,
    deviceTokenHash: await sha256(deviceToken),
    deviceAttestationTokenHash: await sha256(attestationToken),
    pollTokenHash: await sha256(pollToken),
    createdAt: Date.now(),
  };
  const result = await redis('SET', key('pair-code', codeHash), JSON.stringify({ id }), 'EX', PAIR_TTL, 'NX');
  if (result !== 'OK') return false;
  await setJson(key('pair', id), pair, PAIR_TTL);
  return true;
}

export async function pairStatus(id, pollToken) {
  if (!/^[a-f0-9]{24,40}$/.test(id) || typeof pollToken !== 'string' || pollToken.length > 100) return null;
  const pair = await getJson(key('pair', id));
  if (!pair || pair.status === 'pending' && pair.createdAt + PAIR_TTL * 1000 < Date.now()) return null;
  const expected = Buffer.from(String(pair.pollTokenHash ?? ''), 'hex');
  const supplied = Buffer.from(await sha256(pollToken), 'hex');
  if (expected.length !== supplied.length || !timingSafeEqual(expected, supplied)) return null;
  if (pair.status === 'claimed') return { status: 'claimed', deviceId: pair.deviceId, deviceName: pair.deviceName };
  return { status: 'pending', expiresAt: pair.createdAt + PAIR_TTL * 1000 };
}

export async function claimPair(code, ownerId) {
  const codeHash = await sha256(String(code).replace(/[^A-Za-z0-9]/g, '').toUpperCase());
  const codeKey = key('pair-code', codeHash);
  const index = await getJson(codeKey);
  if (!index?.id || !/^[a-f0-9]{24,40}$/.test(index.id)) return 'expired';
  const result = Number(await redis(
    'EVAL', CLAIM_SCRIPT, 4,
    codeKey, key('pair', index.id), key('device', (await getJson(key('pair', index.id)))?.deviceId ?? 'missing'), key('owner-devices', ownerId),
    ownerId, Date.now(), DEVICE_TTL, PAIR_TTL,
  ));
  if (result === 1) return 'claimed';
  if (result === -1) return 'used';
  if (result === -2) return 'device-exists';
  return 'expired';
}
