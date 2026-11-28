// Runs a gateway's models: gg-ai has no provider for "any OpenAI-compatible server", so each saved gateway is
// registered as one (`gw:<id>`) that hands the request to the OpenAI transport with the gateway's baseUrl. Keys
// live in auth.json under the same `gw:<id>` name, which the registry row's authStorageKeys names, so the usual
// credential lookup finds them and nothing here ever sees a key in plain text.
import { providerRegistry, LOCAL_NO_API_KEY } from '@kenkaiiii/gg-ai';
import { providerId, savedGateways } from './gateways.mjs';
import { rowFor } from './catalog.mjs';

// Fields a plain OpenAI-compatible server may reject: every one is an OpenAI/ChatGPT-specific extra, so they're
// dropped unless the gateway is known to take them. `thinking` stays off by default (a server that doesn't know
// `reasoning_effort` answers 400 to every request).
const OPENAI_ONLY = ['accountId', 'cacheRetention', 'promptCacheKey', 'transportSessionId', 'serviceTier', 'strictTools', 'webSearch', 'serverTools', 'deferredTools', 'speed'];

/** The credential name a gateway's key is saved under in auth.json. */
export const keyName = (g) => providerId(g);

/** A saved gateway's key, or null. */
export async function gatewayKey(auth, g) {
  const creds = await auth.getCredentials(keyName(g)).catch(() => null);
  const token = creds?.accessToken;
  return typeof token === 'string' && token && token !== LOCAL_NO_API_KEY ? token : null;
}

/** Saves a gateway's key (and confirms it by asking for the model list elsewhere, in the Model page). */
export async function saveGatewayKey(auth, g, key) {
  const token = String(key ?? '').trim();
  if (!token) throw new Error('empty key');
  await auth.setCredentials(keyName(g), { accessToken: token, refreshToken: '', expiresAt: Date.now() + 100 * 365 * 864e5 });
}

/** Forgets a gateway's key. */
export const removeGatewayKey = (auth, g) => auth.clearCredentials(keyName(g));

/** Requests are kept apart per gateway: gg-agent caches by provider id, and two 'gw:nvidia' accounts must not share. */
export const routeId = (g) => providerId(g);

/**
 * Makes a gateway a provider (again: registering twice replaces it, so a changed address takes effect at once).
 * `openai`: gg-ai's own entry, copied rather than imported so a library update can't change what this sends.
 */
export function registerGateway(g) {
  const base = providerRegistry.get('openai');
  if (!base?.stream) return false;
  const name = providerId(g);
  providerRegistry.register(name, {
    ...base,
    stream: (options) => {
      const cleaned = { ...options, provider: 'openai', baseUrl: g.baseUrl, accountId: undefined };
      for (const k of OPENAI_ONLY) delete cleaned[k];
      if (!g.thinking) delete cleaned.thinking;
      // A loopback server (vLLM on this computer, LM Studio on another machine) may take no key at all; gg-ai's
      // placeholder lets the request go without one.
      if (!cleaned.apiKey) cleaned.apiKey = LOCAL_NO_API_KEY;
      return base.stream(cleaned);
    },
  });
  return true;
}

/** Registers every saved gateway; → the provider ids now available. */
export function registerGateways(saved) {
  const ids = [];
  for (const g of savedGateways(saved)) if (registerGateway(g)) ids.push(providerId(g));
  return ids;
}

/**
 * The registry rows for every saved gateway (its models, read once by catalog.mjs and kept in config). A gateway
 * with no models yet still gets a row for the model the user typed, if they did (g.named).
 */
export function gatewayRows(saved) {
  const rows = [];
  for (const g of savedGateways(saved)) {
    for (const m of Array.isArray(g.models) ? g.models : []) {
      rows.push(rowFor(g, { id: m.id, name: m.name ?? m.id, supports_vision: m.images === true, context_length: m.context }, g.context));
    }
    if (!rows.some((r) => r.provider === providerId(g)) && typeof g.named === 'string' && g.named) {
      rows.push(rowFor(g, { id: g.named, context_length: g.context }, g.context));
    }
  }
  return rows;
}

/** What the user can do about a failed catalog read, in their words. */
export const catalogProblem = (g, reason) => (reason === 'key'
  ? `${g.name} says that key isn't right. Check it in ${g.preset === 'nvidia' ? 'build.nvidia.com' : 'the service\'s console'} and paste it again.`
  : reason === 'models'
    ? `${g.name} is reachable but doesn't publish a model list at ${g.baseUrl}/models. Type the model's name instead.`
    : `I couldn't reach ${g.baseUrl}. Check the address and your connection, then try again.`);

/** A failed request's message, when it's the gateway rather than the model: 401/403 on a saved key, 404 on the path. */
export const gatewayProblem = (g, err) => {
  const text = String(err?.message ?? '');
  if (/401|unauthori[sz]ed|invalid.*api.?key/i.test(text)) return `${g.name} rejected the key. Add it again on the Model page.`;
  if (/404|not found/i.test(text) && /models|completions/i.test(text)) return `${g.name} has no ${text.includes('404') ? 'model at that address' : 'such model'}. Check the model's name on the Model page.`;
  return '';
};
