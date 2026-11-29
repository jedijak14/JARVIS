// What the setup guide offers to connect: sign-in cards, and a card per API key with where to get one.
// A provider that takes a plan key and a pay-per-token key (Kimi, Xiaomi) gets a card for each: they're
// stored apart, and each works only on its own endpoint.
// One card is ours, not gg-core's: NVIDIA (NIM), which serves OpenAI-compatible models on one key. Its key is saved
// under 'nvidia', the name of its entry in gateways.mjs's presets, so saving it adds NVIDIA as a service there —
// its models sit alongside Claude's and Gemini's, read from its own catalog.

import { AuthStorage, apiKeyStorageKeys, getModelsForProvider, providerStorageKeys } from '@kenkaiiii/gg-core';
import { mkdirSync } from 'node:fs';
import path from 'node:path';

// Its folder (~/.gg) is made first: since data moved to ~/Jarvis nothing else makes it, and saving a key on a fresh
// install failed on the lock file beside auth.json (E30, #121, #123).
export function openAuth(file) {
  const auth = new AuthStorage(file);
  mkdirSync(path.dirname(auth.path), { recursive: true });
  return auth;
}

/** Jarvis reads screenshots, so a model that can't see images is never offered, picked or kept. */
export const seesImages = (provider, id) => !!getModelsForProvider(provider).find((m) => m.id === id)?.supportsImages;

/** The first of `prefer` that can run, else the first runnable model. prefer starts with the one last picked on the
 * provider, so signing out and back in (or a model that's briefly unavailable) doesn't drop it for the fast one (#94). */
export const fallbackModel = (prefer, canRun, runnable) => prefer.find((id) => id && canRun(id)) ?? runnable[0]?.id;

/** Everywhere a provider's sign-in and keys are saved, so removing it from Jarvis leaves none behind. */
export const accountKeys = (provider) => [...new Set([...providerStorageKeys(provider), ...apiKeyStorageKeys(provider)])];

// Checked by hand: each opens the provider's own key page (or its console, where keys are made).
export const KEY_LINKS = {
  anthropic: 'https://platform.claude.com/settings/keys', openai: 'https://platform.openai.com/api-keys', gemini: 'https://aistudio.google.com/apikey',
  xai: 'https://console.x.ai/', 'kimi-code': 'https://www.kimi.com/code/console', moonshot: 'https://platform.kimi.ai/console/api-keys',
  glm: 'https://z.ai/manage-apikey/apikey-list', minimax: 'https://platform.minimax.io/console/keys', xiaomi: 'https://platform.xiaomimimo.com/',
  'xiaomi-credits': 'https://platform.xiaomimimo.com/', deepseek: 'https://platform.deepseek.com/api_keys', sakana: 'https://console.sakana.ai/',
  openrouter: 'https://openrouter.ai/settings/keys', huggingface: 'https://huggingface.co/settings/tokens',
  // One OpenCode Console makes the keys for both: Go is the subscription, OpenCode the pay-per-token credits.
  'opencode-go': 'https://opencode.ai/console', opencode: 'https://opencode.ai/console',
};
// NVIDIA: gg-core has no entry for it, so the card is made here (see the note at the top).
export const NVIDIA_PROVIDER = {
  id: 'nvidia', value: 'nvidia', name: 'NVIDIA', // NVIDIA NIM, on build.nvidia.com
  methods: ['apikey'], apiKeyLabel: 'NVIDIA NIM', apiKeyBaseUrl: 'https://integrate.api.nvidia.com/v1',
  methodsDetails: {},
};
const CARD_EXTRAS = { nvidia: { billing: 'Free credits on build.nvidia.com: Llama, Nemotron, DeepSeek, Qwen and hundreds more.', link: 'https://build.nvidia.com/' } };
const SIGN_IN_NAMES = { anthropic: ['Claude', 'Anthropic'], openai: ['ChatGPT', 'OpenAI'] };
// Short enough for a one-line card; gg-core's labels ("Token Plan") don't say whose.
const KEY_NAMES = { 'kimi-code': 'Kimi Code', moonshot: 'Moonshot', xiaomi: 'MiMo Plan', 'xiaomi-credits': 'MiMo Credits', 'opencode-go': 'OpenCode Go', opencode: 'OpenCode' };

/** Sign-in cards, in `ids` order; `on(id)`: signed in with that account (not just a key). */
export const signInCards = (ids, on, labels = {}) =>
  ids.map((id) => ({ id, name: SIGN_IN_NAMES[id]?.[0] ?? labels[id] ?? id, company: SIGN_IN_NAMES[id]?.[1] ?? '', connected: !!on(id) }));

/** The kinds of key a provider takes, as [storage key, label, billing]; one entry for most providers. */
export const keyKinds = (meta) => (meta.apiKeyVariants?.length > 1
  ? meta.apiKeyVariants.map((v) => [v.key, KEY_NAMES[v.key] ?? v.label, v.billing])
  : [[meta.value, KEY_NAMES[meta.value] ?? meta.apiKeyLabel ?? meta.label, meta.methodDetails?.apikey?.billing ?? '']]);

/** Whether a card's id is one of ours (NVIDIA), whose key becomes a gateway rather than a built-in provider's. */
export const isOwnProvider = (id) => id === NVIDIA_PROVIDER.id;

/** Every key provider: gg-core's, then the ones this repo adds (NVIDIA), unless gg-core already lists it. */
export const allKeyProviders = (authProviders) => [...authProviders, ...(authProviders.some((p) => p.value === NVIDIA_PROVIDER.id) ? [] : [NVIDIA_PROVIDER])];

/** One card per kind of API key; `on(id)`: a key of that kind is saved. `id` is what apiKeyLogin takes. */
export const keyCards = (authProviders, on) =>
  allKeyProviders(authProviders).filter((p) => p.methods?.includes('apikey'))
    .flatMap((p) => keyKinds(p).map(([id, name, billing]) => ({
      id, name, billing: CARD_EXTRAS[id]?.billing ?? billing, connected: !!on(id),
      link: CARD_EXTRAS[id]?.link ?? KEY_LINKS[id] ?? null,
    })));
