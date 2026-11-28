// Reads the model list of an OpenAI-compatible gateway (gateways.mjs) and turns it into the registry rows
// Jarvis picks models from. Services describe models differently — NVIDIA sends `max_context_length`, Groq and
// OpenRouter send `context_window`, LiteLLM sends `max_input_tokens`, Mistral sends an `architecture.modalities`
// list — so every shape is read here, and a name is matched for what the catalog doesn't say (vision models
// almost all say "VL", "vision" or "-v" in their id).
import { registerRuntimeModels } from '@kenkaiiii/gg-core';
import { okModel, providerId } from './gateways.mjs';

// A model the agent can't use: embeddings, speech, image/video generation, moderation and rerankers.
const NOT_CHAT = /(?:^|[/_-])(?:embed|embedding|bge-|e5-|gtr-|rerank|moderation|whisper|tts|speech|voice|audio|diffusion|flux|sdxl|stable-diffusion|dall-e|image-gen|video|guard|safety|clip|siglip|deplot|parse|ocr-|bark|music|reranker|colbert|minilm|l6|classifier)/i;
// Models that read pictures: the naming almost every vendor shares.
const SEES_IMAGES = /(?:^|[/_-])(?:vl|vision|vlm|llava|pixtral|internvl|idefics|qwen[^/]*vl|gemma3|llama3?\.2-vision|llama-?4|molmo|pixmo|nemotron-nano-vl|nvlm|phi-3\.5-vision|phi-4-multimodal|minicpm-v|glm-4\.?[15]?v|gpt-4o|gpt-4\.1|gpt-5|o3|o4|intern|seed|step-1v|skywork-v|vision-alpha)/i;
const REASONS = /(?:^|[/_-])(?:reason|thinking|think|r1|qwq|o1|o3|deepseek-r|magistral|reasoner)/i;

/** A context window from any of the field names services use; 0 when the catalog doesn't say. */
export function contextOf(entry) {
  const n = Number(entry?.context_length ?? entry?.max_context_length ?? entry?.context_window ?? entry?.max_input_tokens
    ?? entry?.max_model_len ?? entry?.max_position_embeddings ?? entry?.input_token_limit ?? entry?.top_provider?.context_length);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

/** Whether a catalog entry's id or its `architecture.modalities`/`modality` says it reads pictures. */
export function entrySeesImages(entry) {
  if (typeof entry?.supports_vision === 'boolean') return entry.supports_vision;
  if (typeof entry?.vision === 'boolean') return entry.vision;
  const mods = entry?.architecture?.input_modalities ?? entry?.modalities ?? entry?.input_modalities;
  if (Array.isArray(mods)) return mods.some((m) => /image|vision/i.test(String(m)));
  return SEES_IMAGES.test(String(entry?.id ?? ''));
}

/** Whether a catalog entry is a chat model the agent can drive (not an embedding, a voice, or a picture maker). */
export const isChatModel = (entry) => !!entry && typeof entry.id === 'string' && entry.id.length > 0 && !NOT_CHAT.test(entry.id)
  // Some catalogs say outright what a model does.
  && !['embedding', 'image', 'audio', 'rerank', 'speech'].includes(String(entry?.type ?? entry?.task ?? entry?.mode ?? '').toLowerCase());

/**
 * One model as the registry row it becomes. `g`: the gateway it's served by. `fallbackContext`: what to assume
 * when the catalog doesn't say (the gateway's own setting).
 */
export function rowFor(g, entry, fallbackContext) {
  const id = String(entry.id);
  const sees = entrySeesImages(entry);
  const ctx = contextOf(entry) || fallbackContext || 32768;
  return {
    id,
    name: String(entry.name ?? entry.display_name ?? id).slice(0, 80),
    provider: providerId(g),
    contextWindow: ctx,
    maxOutputTokens: Math.max(512, Math.min(8192, Math.floor(ctx / 4))),
    supportsThinking: typeof entry?.supports_reasoning === 'boolean' ? entry.supports_reasoning : REASONS.test(id),
    supportsImages: sees,
    supportsVideo: false,
    costTier: 'low',
    maxThinkingLevel: 'high',
    // The key is the gateway's own (`gw:<id>`), so two accounts on one service never share one.
    authStorageKeys: [providerId(g)],
  };
}

/**
 * A service's `/models` answer → { models, rows, all, skipped }. `models` is what the gateway keeps (id and whether
 * it reads images, for the Model page's list and the picker), `rows` what the registry gets. Catalogs list far more
 * than an agent can use, so only chat models are kept: `all` counts every entry.
 */
export function parseCatalog(g, body, fallbackContext = 32768) {
  const entries = Array.isArray(body) ? body : Array.isArray(body?.data) ? body.data : Array.isArray(body?.models) ? body.models : [];
  const models = [], rows = [];
  for (const entry of entries) {
    if (!isChatModel(entry) || !okModel(entry)) continue;
    const row = rowFor(g, entry, fallbackContext);
    if (models.some((m) => m.id === row.id)) continue;
    models.push({ id: row.id, name: row.name, images: row.supportsImages, context: row.contextWindow });
    rows.push(row);
  }
  models.sort((a, b) => a.name.localeCompare(b.name));
  return { models, rows, all: entries.length, skipped: entries.length - models.length };
}

/** Where a gateway's model list is: `<baseUrl>/models`. */
export const modelsUrl = (baseUrl) => `${String(baseUrl).replace(/\/+$/, '')}/models`;

/**
 * Asks a gateway what it serves. → { ok, models, rows, all, reason }. Never throws.
 * 401/403 → 'key' (the key is wrong), 404 → 'models' (the address is right but it has no list: ask for one by name),
 * anything else → 'network'.
 */
export async function readCatalog(g, key, { fetchImpl = fetch, timeout = 15_000 } = {}) {
  let res;
  try {
    res = await fetchImpl(modelsUrl(g.baseUrl), {
      headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(timeout),
    });
  } catch { return { ok: false, reason: 'network', models: [], rows: [], all: 0 }; }
  if (res.status === 401 || res.status === 403) return { ok: false, reason: 'key', status: res.status, models: [], rows: [], all: 0 };
  if (res.status === 404) return { ok: false, reason: 'models', status: 404, models: [], rows: [], all: 0 };
  if (!res.ok) return { ok: false, reason: 'network', status: res.status, models: [], rows: [], all: 0 };
  const body = await res.json().catch(() => null);
  if (!body) return { ok: false, reason: 'network', models: [], rows: [], all: 0 };
  const { models, rows, all } = parseCatalog(g, body, g.context);
  return { ok: true, models, rows, all };
}

/** Takes a gateway's models out of the pickers (after its key is removed or it's deleted). */
export const registerGatewayModels = (rows) => { if (rows.length) registerRuntimeModels(rows); };

/** One model the user typed in (a gateway with no `/models`): → a row, or null for an empty id. */
export function namedRow(g, id, { images = false, context } = {}) {
  const clean = String(id ?? '').trim().slice(0, 200);
  if (!clean) return null;
  return rowFor(g, { id: clean, supports_vision: images === true }, context ?? g.context);
}
