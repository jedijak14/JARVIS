import assert from 'node:assert/strict';
import { canPollRelay, createRelayClient, newDeviceCredentials, normalizeRelayUrl, RelayError, shouldSkipAllow, unpairRelayDevice } from '../relay.mjs';

assert.equal(normalizeRelayUrl(' https://relay.example.test/ '), 'https://relay.example.test');
assert.equal(normalizeRelayUrl('http://localhost:3000'), 'http://localhost:3000');
assert.equal(shouldSkipAllow({ allowActions: true, skipAllow: true }), true, 'local preference still works for local requests');
assert.equal(shouldSkipAllow({ remote: true, allowActions: true, skipAllow: true }), false, 'remote actions always retain local confirmation prompts');
assert.equal(shouldSkipAllow({ remote: true, allowActions: false, skipAllow: true }), false, 'the local action permission remains authoritative');
assert.equal(canPollRelay(), false, 'Relay starts locked and unpaired');
assert.equal(canPollRelay({ paired: true }), false, 'a paired desktop still needs explicit unlock and OS verification');
assert.equal(canPollRelay({ paired: true, unlocked: true, sessionLocked: true }), false, 'a locked OS session cannot poll');
assert.equal(canPollRelay({ paired: true, unlocked: true, sessionLocked: false, polling: true }), false, 'a second poll cannot overlap');
assert.equal(canPollRelay({ paired: true, unlocked: true, sessionLocked: false }), true, 'only a paired, unlocked, OS-verified desktop polls');
for (const url of ['http://relay.example.test', 'https://user:pass@relay.example.test', 'https://relay.example.test/path', 'https://relay.example.test/?key=x']) {
  assert.throws(() => normalizeRelayUrl(url), RelayError);
}
const credentials = newDeviceCredentials();
assert.match(credentials.deviceId, /^[a-f0-9]{32}$/);
assert.match(credentials.deviceToken, /^[A-Za-z0-9_-]{43}$/);
assert.match(credentials.attestationToken, /^[A-Za-z0-9_-]{43}$/);
assert.equal(credentials.presenceVersion, 0);
let request;
const client = createRelayClient('https://relay.example.test', async (url, options) => {
  request = { url, options };
  return { ok: true, status: 200, json: async () => ({ tasks: [] }) };
});
await client.poll(credentials);
assert.equal(request.url, 'https://relay.example.test/api/device/poll');
assert.equal(request.options.headers.authorization, `Bearer ${credentials.deviceToken}`);
assert.equal(request.options.headers['x-jarvis-device-id'], credentials.deviceId);
assert.equal(request.options.headers['x-jarvis-device-attestation'], credentials.attestationToken);
assert.equal(request.options.headers['content-type'], 'application/json');
await client.presence(credentials, { state: 'unlocked', version: 1 });
assert.equal(request.url, 'https://relay.example.test/api/device/presence');
assert.equal(request.options.headers['x-jarvis-device-attestation'], credentials.attestationToken);
assert.equal(request.options.body, JSON.stringify({ state: 'unlocked', version: 1 }));
await client.heartbeat(credentials, { id: 'b'.repeat(32), leaseToken: 'lease' });
assert.equal(request.url, 'https://relay.example.test/api/device/heartbeat');
assert.equal(request.options.headers['x-jarvis-device-attestation'], undefined, 'the lock credential is sent only to presence and poll');
await client.pairStatus({ id: 'a'.repeat(32), pollToken: 'secret-poll-token' });
assert.equal(request.url, 'https://relay.example.test/api/pair/status');
assert.equal(request.options.method, 'POST');
assert.equal(request.options.body, JSON.stringify({ id: 'a'.repeat(32), pollToken: 'secret-poll-token' }), 'poll secrets stay out of URL logs');
const savedDevice = { ...credentials, baseUrl: 'https://relay.example.test' };
await unpairRelayDevice(savedDevice, async (url, options) => {
  request = { url, options };
  return { ok: true, status: 200, json: async () => ({}) };
});
assert.equal(request.url, 'https://relay.example.test/api/device/unpair', 'unpair uses the saved Relay origin');
assert.equal(request.options.method, 'POST');
assert.equal(request.options.headers.authorization, `Bearer ${savedDevice.deviceToken}`);
assert.equal(request.options.headers['x-jarvis-device-id'], savedDevice.deviceId);
assert.equal(request.options.body, '{}');
const failing = createRelayClient('https://relay.example.test', async () => ({ ok: false, status: 401, json: async () => ({ error: 'Pairing expired.' }) }));
await assert.rejects(failing.poll(credentials), /Pairing expired/);
console.log('relay client tests: passed');
