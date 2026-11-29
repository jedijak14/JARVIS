import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';
import relayApi from '../api/[...route].js';

const endpoint = (path) => (req, res) => relayApi({ ...req, query: { ...req.query, route: path.split('/') } }, res);
const pairStart = endpoint('pair/start');
const pairClaim = endpoint('pair/claim');
const pairStatus = endpoint('pair/status');
const auth = endpoint('auth');
const tasks = endpoint('tasks');
const chat = endpoint('chat');
const artifact = endpoint('artifact');
const devicePoll = endpoint('device/poll');
const devicePresence = endpoint('device/presence');
const deviceHeartbeat = endpoint('device/heartbeat');
const deviceAck = endpoint('device/ack');
const deviceUnpair = endpoint('device/unpair');

function memoryRedis() {
  const values = new Map(), lists = new Map(), sets = new Map(), zsets = new Map(), counts = new Map();
  const json = (value) => value == null ? null : JSON.parse(value);
  const set = (name, list) => { lists.set(name, list); return list; };
  const run = (command) => {
    const [op, ...args] = command;
    switch (op.toUpperCase()) {
      case 'PING': return 'PONG';
      case 'GET': return values.get(args[0]) ?? null;
      case 'SET': {
        const [name, value, ...options] = args;
        if (options.includes('NX') && values.has(name)) return null;
        values.set(name, String(value)); return 'OK';
      }
      case 'DEL': { let n = 0; for (const name of args) { if (values.delete(name)) n++; lists.delete(name); sets.delete(name); zsets.delete(name); } return n; }
      case 'EXPIRE': return 1;
      case 'INCR': { const n = (counts.get(args[0]) ?? 0) + 1; counts.set(args[0], n); return n; }
      case 'SMEMBERS': return [...(sets.get(args[0]) ?? new Set())];
      case 'SADD': { const s = sets.get(args[0]) ?? new Set(); for (const v of args.slice(1)) s.add(v); sets.set(args[0], s); return s.size; }
      case 'SREM': { const s = sets.get(args[0]) ?? new Set(); let n = 0; for (const v of args.slice(1)) if (s.delete(v)) n++; sets.set(args[0], s); return n; }
      case 'RPUSH': { const l = lists.get(args[0]) ?? []; l.push(...args.slice(1)); lists.set(args[0], l); return l.length; }
      case 'LPUSH': { const l = lists.get(args[0]) ?? []; l.unshift(...args.slice(1)); lists.set(args[0], l); return l.length; }
      case 'LPOP': { const l = lists.get(args[0]) ?? []; const v = l.shift() ?? null; lists.set(args[0], l); return v; }
      case 'LRANGE': { const l = lists.get(args[0]) ?? []; const start = Number(args[1]), end = Number(args[2]); return l.slice(start, end < 0 ? undefined : end + 1); }
      case 'LTRIM': { const l = lists.get(args[0]) ?? []; const start = Number(args[1]), end = Number(args[2]); set(args[0], l.slice(start, end < 0 ? undefined : end + 1)); return 'OK'; }
      case 'EXISTS': return values.has(args[0]) ? 1 : 0;
      case 'ZADD': { const z = zsets.get(args[0]) ?? new Map(); z.set(args[2], Number(args[1])); zsets.set(args[0], z); return 1; }
      case 'ZREM': { const z = zsets.get(args[0]) ?? new Map(); const n = z.delete(args[1]) ? 1 : 0; zsets.set(args[0], z); return n; }
      case 'ZRANGE': { const z = zsets.get(args[0]) ?? new Map(); return [...z.keys()]; }
      case 'EVAL': {
        const script = args[0], keyCount = Number(args[1]), keys = args.slice(2, 2 + keyCount), argv = args.slice(2 + keyCount);
        if (script.includes("redis.call('INCR'")) { const n = (counts.get(keys[0]) ?? 0) + 1; counts.set(keys[0], n); return n; }
        if (script.includes('jarvis-relay:device-presence:v1')) {
          if (!values.has(keys[1])) return 0;
          const old = json(values.get(keys[0]));
          const [state, version, now] = argv.map(String);
          if (old && Number(version) < Number(old.version)) return -1;
          if (old && Number(version) === Number(old.version) && state !== old.state) return -1;
          values.set(keys[0], JSON.stringify({ state, version: Number(version), updatedAt: Number(now) })); return 1;
        }
        if (script.includes("local raw = redis.call('GET', KEYS[2])")) {
          const pair = json(values.get(keys[1]));
          if (!values.has(keys[0]) || !pair) return 0;
          if (pair.status !== 'pending') return -1;
          if (values.has(keys[2])) return -2;
          pair.status = 'claimed'; pair.ownerId = argv[0]; pair.claimedAt = Number(argv[1]);
          values.set(keys[2], JSON.stringify({ ownerId: argv[0], tokenHash: pair.deviceTokenHash, attestationTokenHash: pair.deviceAttestationTokenHash, name: pair.deviceName, createdAt: Number(argv[1]), lastSeenAt: Number(argv[1]) }));
          const devices = sets.get(keys[3]) ?? new Set(); devices.add(pair.deviceId); sets.set(keys[3], devices);
          values.set(keys[1], JSON.stringify(pair)); values.delete(keys[0]); return 1;
        }
        if (script.includes("local raw = redis.call('GET', KEYS[1])") && script.includes("redis.call('SREM', KEYS[4]")) {
          const device = json(values.get(keys[0]));
          if (!device || device.ownerId !== argv[0]) return 0;
          const ids = new Set([...(lists.get(keys[1]) ?? []), ...(zsets.get(keys[2]) ?? new Map()).keys()]);
          const [ownerId, deviceId, taskPrefix, ttl, now] = argv.map(String);
          for (const id of ids) {
            const task = json(values.get(taskPrefix + id));
            if (task?.ownerId !== ownerId || task.deviceId !== deviceId || !['queued', 'running'].includes(task.status)) continue;
            task.status = 'failed'; task.error = 'The paired desktop was removed before this task finished.'; task.updatedAt = Number(now); task.leaseToken = null; task.leaseUntil = null;
            values.set(taskPrefix + id, JSON.stringify(task));
          }
          values.delete(keys[0]); lists.delete(keys[1]); zsets.delete(keys[2]); sets.get(keys[3])?.delete(deviceId); values.delete(keys[4]);
          return 1;
        }
        if (script.includes('local now = tonumber(ARGV[1])')) {
          const [now, leaseMs, maxTasks, _ttl, deviceId, taskPrefix, maxAttempts, presenceLeaseMs, ...tokens] = argv.map((x) => String(x));
          if (!values.has(keys[2])) return JSON.stringify({ revoked: true, tasks: [] });
          const presence = json(values.get(keys[3]));
          if (!presence || presence.state !== 'unlocked' || Number(presence.updatedAt) + Number(presenceLeaseMs) <= Number(now) || Number(presence.updatedAt) > Number(now) + 5000) return JSON.stringify({ revoked: false, locked: true, tasks: [] });
          const queue = lists.get(keys[0]) ?? [], inflight = zsets.get(keys[1]) ?? new Map();
          const expired = [...inflight].filter(([, until]) => until <= Number(now)).slice(0, 20);
          for (const [id] of expired) {
            inflight.delete(id); const task = json(values.get(taskPrefix + id));
            if (!task || task.status !== 'running' || task.deviceId !== deviceId) continue;
            task.leaseToken = null; task.leaseUntil = null; task.updatedAt = Number(now);
            if (Number(task.attempts) >= Number(maxAttempts)) { task.status = 'failed'; task.error = 'The desktop did not finish this task after several attempts.'; }
            else { task.status = 'queued'; queue.unshift(id); }
            values.set(taskPrefix + id, JSON.stringify(task));
          }
          const result = [];
          for (let i = 0; i < Number(maxTasks); i++) {
            const id = queue.shift(); if (!id) break;
            const task = json(values.get(taskPrefix + id));
            if (!task || task.status !== 'queued' || task.deviceId !== deviceId) continue;
            task.status = 'running'; task.attempts = Number(task.attempts || 0) + 1; task.updatedAt = Number(now); task.leaseUntil = Number(now) + Number(leaseMs); task.leaseToken = tokens[i];
            values.set(taskPrefix + id, JSON.stringify(task)); inflight.set(id, task.leaseUntil); result.push(JSON.stringify(task));
          }
          lists.set(keys[0], queue); zsets.set(keys[1], inflight);
          return JSON.stringify({ revoked: false, tasks: result });
        }
        throw new Error(`Unexpected EVAL ${script.slice(0, 50)}`);
      }
      default: throw new Error(`Unexpected Redis command ${op}`);
    }
  };
  return { run };
}

function response() {
  return { statusCode: 200, headers: {}, body: '', setHeader(k, v) { this.headers[k.toLowerCase()] = v; }, end(text) { this.body = text ?? ''; this.ended = true; } };
}
const request = (method, { body, headers = {}, query = {} } = {}) => ({ method, body, query, headers: { host: 'relay.example.test', 'x-forwarded-proto': 'https', 'x-forwarded-for': '203.0.113.11', ...headers } });
const jsonBody = (res) => JSON.parse(res.body);

test('one-time pairing, secure session, cloud artifacts, queued task, desktop lease and revoke', async () => {
  const old = { url: process.env.UPSTASH_REDIS_REST_URL, token: process.env.UPSTASH_REDIS_REST_TOKEN, modelKey: process.env.NVIDIA_NIM_API_KEY, env: process.env.NODE_ENV, fetch: globalThis.fetch };
  process.env.UPSTASH_REDIS_REST_URL = 'https://redis.example.test'; process.env.UPSTASH_REDIS_REST_TOKEN = 'test-token';
  process.env.NVIDIA_NIM_API_KEY = 'test-only-not-a-real-key'; process.env.NODE_ENV = 'test';
  const store = memoryRedis();
  const mermaid = 'flowchart LR\n  A[Start] --> B[Finish]';
  const html = '<!doctype html><html><head><title>Artifact</title></head><body><h1>Rendered safely</h1></body></html>';
  const modelReply = `Here is the diagram.\n\n\`\`\`mermaid\n${mermaid}\n\`\`\`\n\n\`\`\`html\n${html}\n\`\`\``;
  globalThis.fetch = async (url, init = {}) => {
    if (String(url).startsWith('https://integrate.api.nvidia.com/')) return new Response(JSON.stringify({ choices: [{ message: { content: modelReply } }] }), { status: 200 });
    const result = store.run(JSON.parse(init.body));
    return new Response(JSON.stringify({ result }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  try {
    const deviceId = randomBytes(16).toString('hex'), deviceToken = randomBytes(32).toString('base64url'), attestationToken = randomBytes(32).toString('base64url');
    const legacyStart = response();
    await pairStart(request('POST', { body: { deviceId, deviceToken, deviceName: 'Legacy desktop' } }), legacyStart);
    assert.equal(legacyStart.statusCode, 400, 'pairing requires the independent lock-attestation credential');
    const startRes = response();
    await pairStart(request('POST', { body: { deviceId, deviceToken, attestationToken, deviceName: 'Test desktop' } }), startRes);
    assert.equal(startRes.statusCode, 201, startRes.body);
    const started = jsonBody(startRes); assert.match(started.code, /^[A-HJ-NP-Z2-9]{4}(-[A-HJ-NP-Z2-9]{4}){2}$/);
    assert.ok(started.pollToken && !startRes.body.includes(deviceToken) && !startRes.body.includes(attestationToken), 'pair response never echoes desktop credentials');

    const authRes = response();
    await auth(request('GET', { headers: { origin: 'https://relay.example.test' } }), authRes);
    assert.equal(authRes.statusCode, 200); assert.equal(jsonBody(authRes).paired, false);
    const cookie = authRes.headers['set-cookie'].split(';')[0];

    const claimRes = response();
    await pairClaim(request('POST', { body: { code: started.code }, headers: { origin: 'https://relay.example.test', cookie } }), claimRes);
    assert.equal(claimRes.statusCode, 200); assert.equal(jsonBody(claimRes).ok, true);
    const statusRes = response();
    await pairStatus(request('POST', { body: { id: started.id, pollToken: started.pollToken } }), statusRes);
    assert.equal(statusRes.statusCode, 200); assert.equal(jsonBody(statusRes).status, 'claimed');
    assert.equal(jsonBody(statusRes).deviceId, deviceId);
    assert.equal('ownerId' in jsonBody(statusRes), false, 'the pairing poll does not expose the browser owner identifier');
    const wrongPollToken = response();
    await pairStatus(request('POST', { body: { id: started.id, pollToken: 'wrong-token' } }), wrongPollToken);
    assert.equal(wrongPollToken.statusCode, 404, 'pair polling requires the full one-time secret');

    const crossOrigin = response();
    await chat(request('POST', { body: { message: 'should be blocked' }, headers: { origin: 'https://attacker.example', cookie } }), crossOrigin);
    assert.equal(crossOrigin.statusCode, 403, 'session writes reject cross-origin requests');
    const insecureOrigin = response();
    await chat(request('POST', { body: { message: 'should be blocked too' }, headers: { origin: 'http://relay.example.test', cookie } }), insecureOrigin);
    assert.equal(insecureOrigin.statusCode, 403, 'same-host insecure origins are not same-origin with HTTPS Relay');

    const foreignId = 'a'.repeat(32), foreignKey = `jarvis-relay:v1:conversation:${foreignId}`;
    store.run(['SET', foreignKey, JSON.stringify({ id: foreignId, ownerId: 'another-owner', title: 'Private', turns: [{ role: 'assistant', content: 'secret' }] })]);
    const foreignWrite = response();
    await chat(request('POST', { body: { id: foreignId, message: 'overwrite the other owner' }, headers: { origin: 'https://relay.example.test', cookie } }), foreignWrite);
    assert.equal(foreignWrite.statusCode, 404, 'posting to another owner’s conversation never treats it as new');
    assert.equal(JSON.parse(store.run(['GET', foreignKey])).turns[0].content, 'secret', 'another owner’s history remains intact');

    const chatRes = response();
    await chat(request('POST', { body: { message: 'Make a flow diagram and a small HTML artifact.' }, headers: { origin: 'https://relay.example.test', cookie } }), chatRes);
    assert.equal(chatRes.statusCode, 200); const chatResult = jsonBody(chatRes);
    assert.equal(chatResult.artifacts.length, 2);
    assert.equal('ownerId' in chatResult.conversation, false);
    assert.equal(chatResult.conversation.turns[0].role, 'user');
    const conversationRes = response();
    await chat(request('GET', { query: { id: chatResult.conversation.id }, headers: { origin: 'https://relay.example.test', cookie } }), conversationRes);
    assert.equal(conversationRes.statusCode, 200); assert.equal('ownerId' in jsonBody(conversationRes).conversation, false);
    const htmlArtifact = chatResult.artifacts.find((x) => x.type === 'html');
    const artifactRes = response();
    await artifact(request('GET', { query: { id: htmlArtifact.id }, headers: { origin: 'https://relay.example.test', cookie } }), artifactRes);
    assert.equal(artifactRes.statusCode, 200); assert.match(jsonBody(artifactRes).artifact.source, /Rendered safely/);
    assert.equal('ownerId' in jsonBody(artifactRes).artifact, false);

    const taskRes = response();
    await tasks(request('POST', { body: { prompt: 'Check the report on my desktop.' }, headers: { origin: 'https://relay.example.test', cookie } }), taskRes);
    assert.equal(taskRes.statusCode, 202); const taskId = jsonBody(taskRes).task.id;
    assert.equal('ownerId' in jsonBody(taskRes).task, false);
    const deviceHeaders = { 'x-jarvis-device-id': deviceId, authorization: `Bearer ${deviceToken}` };
    const attestedHeaders = { ...deviceHeaders, 'x-jarvis-device-attestation': attestationToken };
    const pairedDevice = JSON.parse(store.run(['GET', `jarvis-relay:v1:device:${deviceId}`]));
    assert.equal(pairedDevice.tokenHash.length, 64); assert.notEqual(pairedDevice.tokenHash, deviceToken);
    assert.equal(pairedDevice.attestationTokenHash.length, 64); assert.notEqual(pairedDevice.attestationTokenHash, attestationToken);
    const bearerOnlyPoll = response();
    await devicePoll(request('POST', { body: {}, headers: deviceHeaders }), bearerOnlyPoll);
    assert.equal(bearerOnlyPoll.statusCode, 401, 'the desktop bearer alone cannot poll without the separate attestation credential');
    const noPresencePoll = response();
    await devicePoll(request('POST', { body: {}, headers: attestedHeaders }), noPresencePoll);
    assert.equal(noPresencePoll.statusCode, 423, 'tasks are not claimable until the desktop publishes a fresh unlocked state');
    const initialLockedPresence = response();
    await devicePresence(request('POST', { body: { state: 'locked', version: 0 }, headers: attestedHeaders }), initialLockedPresence);
    assert.equal(initialLockedPresence.statusCode, 200, 'a newly paired desktop can publish its initial locked state at version zero');
    const lockedPresencePoll = response();
    await devicePoll(request('POST', { body: {}, headers: attestedHeaders }), lockedPresencePoll);
    assert.equal(lockedPresencePoll.statusCode, 423, 'the initial locked state cannot claim queued work');
    const unlockedPresence = response();
    await devicePresence(request('POST', { body: { state: 'unlocked', version: 1 }, headers: attestedHeaders }), unlockedPresence);
    assert.equal(unlockedPresence.statusCode, 200); assert.equal(jsonBody(unlockedPresence).state, 'unlocked');
    const wrongAttestation = response();
    await devicePresence(request('POST', { body: { state: 'unlocked', version: 2 }, headers: { ...deviceHeaders, 'x-jarvis-device-attestation': 'wrong' } }), wrongAttestation);
    assert.equal(wrongAttestation.statusCode, 401, 'a device bearer cannot forge the separate UI-lock assertion');
    const pollRes = response();
    await devicePoll(request('POST', { body: {}, headers: attestedHeaders }), pollRes);
    assert.equal(pollRes.statusCode, 200); const leased = jsonBody(pollRes).tasks[0];
    assert.equal(leased.id, taskId); assert.equal(leased.prompt, 'Check the report on my desktop.'); assert.ok(leased.leaseToken);
    const wrongHeartbeat = response();
    await deviceHeartbeat(request('POST', { body: { id: taskId, leaseToken: 'wrong' }, headers: deviceHeaders }), wrongHeartbeat);
    assert.equal(wrongHeartbeat.statusCode, 409, 'a task lease cannot be renewed without its secret token');

    const heartbeatRes = response();
    await deviceHeartbeat(request('POST', { body: { id: taskId, leaseToken: leased.leaseToken }, headers: deviceHeaders }), heartbeatRes);
    assert.equal(heartbeatRes.statusCode, 200);
    const wrongAck = response();
    await deviceAck(request('POST', { body: { id: taskId, leaseToken: 'wrong', status: 'completed', result: 'spoofed' }, headers: deviceHeaders }), wrongAck);
    assert.equal(wrongAck.statusCode, 409, 'a task cannot be completed without its current lease token');
    const ackRes = response();
    await deviceAck(request('POST', { body: { id: taskId, leaseToken: leased.leaseToken, status: 'completed', result: 'Checked locally.' }, headers: deviceHeaders }), ackRes);
    assert.equal(ackRes.statusCode, 200);
    const tasksRes = response();
    await tasks(request('GET', { headers: { origin: 'https://relay.example.test', cookie } }), tasksRes);
    assert.equal(jsonBody(tasksRes).tasks[0].status, 'completed');
    assert.equal(jsonBody(tasksRes).tasks[0].result, 'Checked locally.');

    const lockRes = response();
    await devicePresence(request('POST', { body: { state: 'locked', version: 2 }, headers: attestedHeaders }), lockRes);
    assert.equal(lockRes.statusCode, 200);
    const lockedPoll = response();
    await devicePoll(request('POST', { body: {}, headers: attestedHeaders }), lockedPoll);
    assert.equal(lockedPoll.statusCode, 423, 'the cloud refuses polls after the desktop attests that it is locked');
    const unlockAgain = response();
    await devicePresence(request('POST', { body: { state: 'unlocked', version: 3 }, headers: attestedHeaders }), unlockAgain);
    assert.equal(unlockAgain.statusCode, 200);
    const presenceKey = `jarvis-relay:v1:device-presence:${deviceId}`;
    const stalePresence = JSON.parse(store.run(['GET', presenceKey])); stalePresence.updatedAt = Date.now() - 21_000;
    store.run(['SET', presenceKey, JSON.stringify(stalePresence)]);
    const expiredPoll = response();
    await devicePoll(request('POST', { body: {}, headers: attestedHeaders }), expiredPoll);
    assert.equal(expiredPoll.statusCode, 423, 'the cloud fails closed after the 30-second unlock lease expires');
    const staleTransition = response();
    await devicePresence(request('POST', { body: { state: 'locked', version: 2 }, headers: attestedHeaders }), staleTransition);
    assert.equal(staleTransition.statusCode, 409, 'an out-of-order old lock-state update cannot overwrite a newer state');

    const queuedRes = response();
    await tasks(request('POST', { body: { prompt: 'This should be cancelled on unpair.' }, headers: { origin: 'https://relay.example.test', cookie } }), queuedRes);
    assert.equal(queuedRes.statusCode, 202); const queuedTaskId = jsonBody(queuedRes).task.id;

    const unpairRes = response();
    await deviceUnpair(request('POST', { body: {}, headers: deviceHeaders }), unpairRes);
    assert.equal(unpairRes.statusCode, 200);
    assert.equal(store.run(['GET', presenceKey]), null, 'unpair removes the server-side unlock lease');
    const cancelled = JSON.parse(store.run(['GET', `jarvis-relay:v1:task:${queuedTaskId}`]));
    assert.equal(cancelled.status, 'failed', 'unpair atomically cancels tasks still queued in the cloud');
    const authAfterRes = response();
    await auth(request('GET', { headers: { origin: 'https://relay.example.test', cookie } }), authAfterRes);
    assert.equal(jsonBody(authAfterRes).paired, false);
    const signOut = response();
    await auth(request('DELETE', { body: {}, headers: { origin: 'https://relay.example.test', cookie } }), signOut);
    assert.equal(signOut.statusCode, 200, 'a browser can forget its session even after the last desktop is removed');
    assert.match(signOut.headers['set-cookie'], /Max-Age=0/);
    const revokedPoll = response();
    await devicePoll(request('POST', { body: {}, headers: deviceHeaders }), revokedPoll);
    assert.equal(revokedPoll.statusCode, 401);
  } finally {
    globalThis.fetch = old.fetch;
    for (const [name, value] of Object.entries({ UPSTASH_REDIS_REST_URL: old.url, UPSTASH_REDIS_REST_TOKEN: old.token, NVIDIA_NIM_API_KEY: old.modelKey, NODE_ENV: old.env })) {
      if (value == null) delete process.env[name]; else process.env[name] = value;
    }
  }
});
