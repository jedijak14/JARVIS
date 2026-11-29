// Voice mode: how Jarvis talks. 'classic' is on-device speech-to-text, the text brain, then text-to-speech; 'live' is a
// Gemini Live call (speech to speech). Stored in config as voiceMode; read at startup, flipped from Settings.
export const VOICE_MODES = ['classic', 'live'];
export const DEFAULT_VOICE_MODE = 'classic';
export const DEFAULT_LIVE_MODEL = 'gemini-3.8-live';

// The active mode: anything but 'live' (a missing field, a hand-edit gone wrong) is Classic.
export const voiceModeOf = (config) => (config?.voiceMode === 'live' ? 'live' : DEFAULT_VOICE_MODE);

// Sets the mode; false (nothing changed) for a value that is not a mode.
export function setVoiceMode(config, mode) {
  if (!VOICE_MODES.includes(mode)) return false;
  config.voiceMode = mode;
  return true;
}

// The Gemini Live voice: the one in config, else the Gemini voice the current look speaks in (closest to Jarvis today).
export const liveVoiceOf = (config, lookVoice) => config?.liveVoice || lookVoice;

// Picks the Live voice (setup's reply step in Live); false (nothing changed) for a name not in the prebuilt list.
export function setLiveVoice(config, voice, voices) {
  if (!voices.some((v) => v.id === voice)) return false;
  config.liveVoice = voice;
  return true;
}

// What a Live call runs on (config.liveEngine). 'local' is the pipeline they already have, hands-free: any provider,
// the voice they picked, no second key and nothing metered per call (so it costs nothing beyond the model they already
// pay nothing extra for: Kokoro on this computer, or a free key's models). 'gemini' is a Gemini Live call: speech to
// speech in one of Gemini's own voices, which needs a Gemini key and its own quota. Anything else (never set, a
// hand-edit) is Local: it is the one that always works, and the free one.
export const LIVE_ENGINES = ['local', 'gemini'];
export const DEFAULT_LIVE_ENGINE = 'local';
export const LIVE_ENGINE_WHY = {
  local: 'Free and unlimited: hands-free on the brain and the voice you already set up, any model, any voice (Kokoro runs on this computer, offline), with the tools, memory and files Classic has. No second key, and no per-call quota to run out of.',
  gemini: 'A Gemini Live call: speech to speech over one connection, in one of Gemini\'s 30 voices. Needs a Gemini key and its own quota, and it listens and answers on its own instead of through your usual model.',
};
export const liveEngineOf = (config) => (config?.liveEngine === 'gemini' ? 'gemini' : DEFAULT_LIVE_ENGINE);
export function setLiveEngine(config, engine) {
  if (!LIVE_ENGINES.includes(engine)) return false;
  config.liveEngine = engine;
  return true;
}
