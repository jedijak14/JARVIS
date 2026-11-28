// Endpoints the user adds with their own API key: NVIDIA NIM, Groq, Mistral and the rest of the world's
// OpenAI-compatible services, their own vLLM box, or a gateway in front of several of them. Each one is a
// provider of its own (gateway.mjs does the lookup) so its models sit beside Claude, ChatGPT and Gemini in the
// Model page, and its key is saved under `gw:<id>` in auth.json, apart from every built-in provider's.
//
// Nothing here talks to the network: `catalog.mjs` reading a service's model list and `gateway.mjs` sending a
// request are the only places that do.
import { KEY_LINKS } from './providers.mjs';
import { serverUrl } from './local.mjs';

/** Where an OpenAI-compatible service lives, and what its catalog can tell us (checked against each service's
 *  docs, Nov 2026). `images`: 'some' = the catalog says which models read images, 'no' = none do, 'some' when
 *  unsure (the user's toggle in the Model page decides for models the catalog doesn't describe). */
export const PRESETS = [
  {
    id: 'nvidia', name: 'NVIDIA NIM', company: 'NVIDIA', baseUrl: 'https://integrate.api.nvidia.com/v1',
    link: 'https://build.nvidia.com/', why: 'Free credits on build.nvidia.com: Llama, Nemotron, DeepSeek, Qwen and hundreds more.',
    images: 'some', context: 131072,
  },
  {
    id: 'groq', name: 'Groq', company: 'Groq', baseUrl: 'https://api.groq.com/openai/v1',
    link: 'https://console.groq.com/keys', why: 'The fastest tokens anywhere: Llama, Qwen, Kimi and more, on a free tier.',
    images: 'some', context: 131072,
  },
  {
    id: 'cerebras', name: 'Cerebras', company: 'Cerebras', baseUrl: 'https://api.cerebras.ai/v1',
    link: 'https://cloud.cerebras.ai/', why: 'Wafer-scale speeds, with a free tier: Llama and Qwen.',
    images: 'no', context: 65536,
  },
  {
    id: 'mistral', name: 'Mistral', company: 'Mistral AI', baseUrl: 'https://api.mistral.ai/v1',
    link: 'https://console.mistral.ai/api-keys/', why: 'Mistral Large and Medium, Pixtral for images, with a free experiment tier.',
    images: 'some', context: 131072,
  },
  {
    id: 'together', name: 'Together AI', company: 'Together', baseUrl: 'https://api.together.xyz/v1',
    link: 'https://api.together.ai/settings/api-keys', why: 'Open weights at scale: Llama, Qwen, DeepSeek; a small free allowance.',
    images: 'some', context: 131072,
  },
  {
    id: 'fireworks', name: 'Fireworks', company: 'Fireworks AI', baseUrl: 'https://api.fireworks.ai/inference/v1',
    link: 'https://fireworks.ai/account/api-keys', why: 'Fast serving of open models, with a free trial.',
    images: 'some', context: 131072,
  },
  {
    id: 'siliconflow', name: 'SiliconFlow', company: 'SiliconFlow', baseUrl: 'https://api.siliconflow.cn/v1',
    link: 'https://cloud.siliconflow.cn/account/ak', why: 'Qwen, DeepSeek and GLM served from Asia; some models are free.',
    images: 'some', context: 131072,
  },
  {
    id: 'ollama-cloud', name: 'Ollama Cloud', company: 'Ollama', baseUrl: 'https://ollama.com/v1',
    link: 'https://ollama.com/settings/keys', why: 'Ollama\'s models run in the cloud on your Ollama account, when this computer can\'t.',
    images: 'some', context: 131072,
  },
  {
    id: 'openai-compatible', name: 'Other (OpenAI-compatible)', company: '', baseUrl: '',
    link: null, why: 'Any server that speaks OpenAI\'s API: vLLM, LM Studio on another machine, LiteLLM, Portkey, a company gateway.',
    images: 'some', context: 32768,
  },
];

export const PRESET = (id) => PRESETS.find((p) => p.id === id) ?? null;
export const MAX_GATEWAYS = 16;

/** The page a key for this service comes from: the preset's own link, the shared list's, else null. */
export const keyLink = (preset) => preset?.link ?? KEY_LINKS[preset?.id] ?? null;

/** The provider id a gateway's models run under ('gw:nvidia'), and back. */
export const providerId = (g) => `gw:${g.id}`;
export const isGatewayProvider = (p) => typeof p === 'string' && p.startsWith('gw:');

const okName = (s) => typeof s === 'string' && s.trim().length > 0 && s.length <= 40;

/** A gateway id from the name it's shown by: `nvidia`, `my-server`, `nvidia-2` when taken. */
export function gatewayId(name, taken = []) {
  const base = String(name ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24) || 'gateway';
  const used = new Set(taken);
  let id = base;
  for (let n = 2; used.has(id); n++) id = `${base}-${n}`;
  return id;
}

/** Every saved gateway that's still valid, as stored (config.gateways). */
export const savedGateways = (list) => (Array.isArray(list) ? list : []).filter(okGateway);

export function okGateway(g) {
  return !!g && typeof g === 'object' && typeof g.id === 'string' && /^[a-z0-9][a-z0-9-]{0,23}$/.test(g.id)
    && okName(g.name) && typeof g.baseUrl === 'string';
}

/** The stored gateway a provider id names ('gw:nvidia' → the nvidia entry), or null. */
export function gatewayFor(saved, provider) {
  if (!isGatewayProvider(provider)) return null;
  const g = savedGateways(saved).find((x) => `gw:${x.id}` === provider);
  return g ?? null;
}

/** A model row read from a service's catalog, as the gateway keeps it. */
export const okModel = (m) => !!m && typeof m.id === 'string' && m.id.length > 0 && m.id.length <= 200;

/**
 * A new gateway from the Model page's form: { preset, name, baseUrl, images, context }. `images` is the user's
 * answer for models whose catalog says nothing: true, false, or undefined for "don't know" (no picture is sent).
 * → { gateway } or { error } in the user's words.
 */
export function newGateway(saved, { preset = 'openai-compatible', name, baseUrl, images, context } = {}) {
  const list = savedGateways(saved);
  if (list.length >= MAX_GATEWAYS) return { error: `You can add up to ${MAX_GATEWAYS} services. Remove one first.` };
  const pre = PRESET(preset);
  if (!pre) return { error: 'Pick a service from the list (or Other for your own server).' };
  const url = serverUrl(baseUrl || pre.baseUrl);
  if (!url) return { error: "That address doesn't look right. It should start with http:// or https://, like https://api.example.com/v1" };
  const shown = String(name ?? '').trim().replace(/\s+/g, ' ').slice(0, 40) || pre.name;
  if (!okName(shown)) return { error: 'Give it a name.' };
  // A second account on the same service is two keys on one address: allowed, but it needs a name of its own so
  // the two are told apart in the Model page.
  const same = list.find((g) => g.baseUrl === url);
  if (same && same.name.toLowerCase() === shown.toLowerCase()) return { error: `${same.name} already uses that address. Give this one another name to add a second account.` };
  const ctx = Number(context);
  return {
    gateway: {
      // A known service keeps its own id ('nvidia'), so two NVIDIA accounts get 'nvidia' and 'nvidia-2'.
      id: gatewayId(pre.id === 'openai-compatible' ? shown : pre.id, list.map((g) => g.id)),
      name: shown,
      preset: pre.id,
      baseUrl: url,
      // Models this service's catalog doesn't describe are assumed to read images only when asked, and 'some'
      // presets (NVIDIA, Groq…) mark the ones it does describe; nothing is sent a picture it can't read.
      images: images === true ? true : images === false ? false : null,
      models: [], // read from the service (catalog.mjs); empty until then
      at: 0, // when models was read
      context: Number.isFinite(ctx) && ctx >= 4096 ? Math.min(Math.floor(ctx), 4_000_000) : pre.context,
      thinking: false, // reasoning_effort is only sent once a model is known to want it
    },
  };
}

/** Whether the catalog's answer (or the user's) says this model of this gateway reads images. */
export const modelSeesImages = (g, model) => (typeof model?.images === 'boolean' ? model.images : g.images === true);
