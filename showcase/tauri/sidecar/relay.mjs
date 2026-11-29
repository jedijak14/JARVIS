import { randomBytes } from 'node:crypto';

export class RelayError extends Error {
  constructor(message, status = 0) { super(message); this.name = 'RelayError'; this.status = status; }
}

export function normalizeRelayUrl(value) {
  let url;
  try { url = new URL(String(value ?? '').trim()); } catch { throw new RelayError('Enter the HTTPS URL of your Jarvis Relay deployment.'); }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) throw new RelayError('Relay URLs must use HTTPS. HTTP is allowed only for localhost testing.');
  if (url.username || url.password || url.search || url.hash || !['', '/'].includes(url.pathname)) throw new RelayError('Enter the deployment origin only, without a path, credentials, query or fragment.');
  return url.origin;
}

export function newDeviceCredentials() {
  return {
    deviceId: randomBytes(16).toString('hex'),
    deviceToken: randomBytes(32).toString('base64url'),
    attestationToken: randomBytes(32).toString('base64url'),
    presenceVersion: 0,
  };
}

/** Remote work never inherits the user's local "skip Allow" preference. */
export const shouldSkipAllow = ({ remote = false, allowActions = false, skipAllow = false } = {}) => !remote && !!allowActions && !!skipAllow;

/** Polls require pairing, explicit unlock, a verified unlocked OS session, and no overlapping poll. */
export const canPollRelay = ({ paired = false, unlocked = false, sessionLocked = true, polling = false } = {}) => !!paired && !!unlocked && !sessionLocked && !polling;

export function createRelayClient(baseUrl, fetchImpl = globalThis.fetch) {
  const origin = normalizeRelayUrl(baseUrl);
  async function call(path, { method = 'GET', body, device, attest = false } = {}) {
    const headers = {};
    if (body != null) headers['content-type'] = 'application/json';
    if (device) {
      headers.authorization = `Bearer ${device.deviceToken}`;
      headers['x-jarvis-device-id'] = device.deviceId;
    }
    if (attest) {
      if (!device?.attestationToken) throw new RelayError('This desktop needs a fresh pairing to verify its lock state.');
      headers['x-jarvis-device-attestation'] = device.attestationToken;
    }
    let response;
    try {
      response = await fetchImpl(`${origin}/api/${path}`, {
        method, headers, ...(body != null ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(12_000),
      });
    } catch {
      throw new RelayError('Jarvis Relay could not be reached. Check the internet connection and deployment URL.');
    }
    let data;
    try { data = await response.json(); } catch { data = null; }
    if (!response.ok) throw new RelayError(data?.error || 'Jarvis Relay rejected the request. Try again.', response.status);
    return data ?? {};
  }
  return {
    origin,
    startPair: (body) => call('pair/start', { method: 'POST', body }),
    pairStatus: ({ id, pollToken }) => call('pair/status', { method: 'POST', body: { id, pollToken } }),
    poll: (device) => call('device/poll', { method: 'POST', body: {}, device, attest: true }),
    presence: (device, state) => call('device/presence', { method: 'POST', body: state, device, attest: true }),
    heartbeat: (device, task) => call('device/heartbeat', { method: 'POST', body: task, device }),
    ack: (device, task) => call('device/ack', { method: 'POST', body: task, device }),
    unpair: (device) => call('device/unpair', { method: 'POST', body: {}, device }),
  };
}

/** Uses the saved pairing origin when cancelling a desktop's credentials and queued tasks. */
export function unpairRelayDevice(device, fetchImpl) {
  return createRelayClient(device?.baseUrl, fetchImpl).unpair(device);
}
