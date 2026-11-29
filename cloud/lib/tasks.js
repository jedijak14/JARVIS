import { timingSafeEqual } from 'node:crypto';
import { getJson, key, redis, setJson } from './redis.js';

export const TASK_TTL = 60 * 60 * 24 * 30;
const LEASE_MS = 2 * 60 * 1000;
const MAX_ATTEMPTS = 8;
const validLeaseToken = (a, b) => {
  const left = Buffer.from(String(a ?? '')), right = Buffer.from(String(b ?? ''));
  return left.length > 0 && left.length === right.length && timingSafeEqual(left, right);
};

const REVOKE_DEVICE = `
local raw = redis.call('GET', KEYS[1])
if not raw then return 0 end
local device = cjson.decode(raw)
if device.ownerId ~= ARGV[1] then return 0 end
local ids = redis.call('LRANGE', KEYS[2], 0, -1)
local inflight = redis.call('ZRANGE', KEYS[3], 0, -1)
local seen = {}
for _, id in ipairs(ids) do seen[id] = true end
for _, id in ipairs(inflight) do seen[id] = true end
local prefix = ARGV[3]
local ttl = tonumber(ARGV[4])
local now = tonumber(ARGV[5])
for id, _ in pairs(seen) do
  local taskRaw = redis.call('GET', prefix .. id)
  if taskRaw then
    local task = cjson.decode(taskRaw)
    if task.ownerId == ARGV[1] and task.deviceId == ARGV[2] and (task.status == 'queued' or task.status == 'running') then
      task.status = 'failed'
      task.error = 'The paired desktop was removed before this task finished.'
      task.updatedAt = now
      task.leaseToken = nil
      task.leaseUntil = nil
      redis.call('SET', prefix .. id, cjson.encode(task), 'EX', ttl)
    end
  end
end
redis.call('DEL', KEYS[1], KEYS[2], KEYS[3])
redis.call('SREM', KEYS[4], ARGV[2])
return 1
`;

const CLAIM_TASKS = `
local now = tonumber(ARGV[1])
local leaseMs = tonumber(ARGV[2])
local maxTasks = tonumber(ARGV[3])
local ttl = tonumber(ARGV[4])
local deviceId = ARGV[5]
if not redis.call('EXISTS', KEYS[3]) then return cjson.encode({ revoked = true, tasks = {} }) end
local expired = redis.call('ZRANGEBYSCORE', KEYS[2], '-inf', now, 'LIMIT', 0, 20)
for _, id in ipairs(expired) do
  redis.call('ZREM', KEYS[2], id)
  local raw = redis.call('GET', ARGV[6] .. id)
  if raw then
    local task = cjson.decode(raw)
    if task.status == 'running' and task.deviceId == deviceId then
      task.leaseToken = nil
      task.leaseUntil = nil
      if (tonumber(task.attempts) or 0) >= tonumber(ARGV[7]) then
        task.status = 'failed'
        task.error = 'The desktop did not finish this task after several attempts.'
        task.updatedAt = now
        redis.call('SET', ARGV[6] .. id, cjson.encode(task), 'EX', ttl)
      else
        task.status = 'queued'
        task.updatedAt = now
        redis.call('SET', ARGV[6] .. id, cjson.encode(task), 'EX', ttl)
        redis.call('LPUSH', KEYS[1], id)
      end
    end
  end
end
local tasks = {}
for i = 1, maxTasks do
  local id = redis.call('LPOP', KEYS[1])
  if not id then break end
  local raw = redis.call('GET', ARGV[6] .. id)
  if raw then
    local task = cjson.decode(raw)
    if task.status == 'queued' and task.deviceId == deviceId then
      task.status = 'running'
      task.attempts = (tonumber(task.attempts) or 0) + 1
      task.updatedAt = now
      task.leaseUntil = now + leaseMs
      task.leaseToken = ARGV[7 + i]
      redis.call('SET', ARGV[6] .. id, cjson.encode(task), 'EX', ttl)
      redis.call('ZADD', KEYS[2], task.leaseUntil, id)
      table.insert(tasks, cjson.encode(task))
    end
  end
end
return cjson.encode({ revoked = false, tasks = tasks })
`;

export async function enqueueTask({ id, ownerId, deviceId, prompt }) {
  const now = Date.now();
  const task = { id, ownerId, deviceId, prompt, status: 'queued', attempts: 0, createdAt: now, updatedAt: now };
  await setJson(key('task', id), task, TASK_TTL);
  await redis('RPUSH', key('task-queue', deviceId), id);
  await redis('EXPIRE', key('task-queue', deviceId), TASK_TTL);
  return task;
}

export async function claimTasks(deviceId, leaseTokens) {
  const inflight = key('task-inflight', deviceId);
  const raw = await redis(
    'EVAL', CLAIM_TASKS, 3,
    key('task-queue', deviceId), inflight, key('device', deviceId),
    Date.now(), LEASE_MS, leaseTokens.length, TASK_TTL, deviceId, key('task', ''), MAX_ATTEMPTS, ...leaseTokens,
  );
  let payload;
  try { payload = JSON.parse(raw); } catch { payload = { revoked: false, tasks: [] }; }
  return { ...payload, tasks: (payload.tasks ?? []).map((value) => { try { return JSON.parse(value); } catch { return null; } }).filter(Boolean) };
}

export async function taskForDevice(id, deviceId) {
  if (!/^[a-f0-9]{24,40}$/.test(id)) return null;
  const task = await getJson(key('task', id));
  return task?.deviceId === deviceId ? task : null;
}

export async function renewTaskLease(task, token) {
  if (!task || task.status !== 'running' || !validLeaseToken(token, task.leaseToken)) return false;
  task.leaseUntil = Date.now() + LEASE_MS;
  task.updatedAt = Date.now();
  await setJson(key('task', task.id), task, TASK_TTL);
  await redis('ZADD', key('task-inflight', task.deviceId), task.leaseUntil, task.id);
  return true;
}

export async function finishTask(task, { token, status, result = '', error = '' }) {
  if (!task || task.status !== 'running' || !validLeaseToken(token, task.leaseToken)) return false;
  task.status = status === 'failed' ? 'failed' : 'completed';
  task.result = String(result).slice(0, 6000);
  task.error = String(error).slice(0, 500);
  task.updatedAt = Date.now();
  task.leaseToken = null;
  task.leaseUntil = null;
  await setJson(key('task', task.id), task, TASK_TTL);
  await redis('ZREM', key('task-inflight', task.deviceId), task.id);
  return true;
}

export async function revokeDevice(ownerId, deviceId) {
  const result = await redis(
    'EVAL', REVOKE_DEVICE, 4,
    key('device', deviceId), key('task-queue', deviceId), key('task-inflight', deviceId), key('owner-devices', ownerId),
    ownerId, deviceId, key('task', ''), TASK_TTL, Date.now(),
  );
  return Number(result) === 1;
}
