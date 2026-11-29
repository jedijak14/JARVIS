// Voice mode: Classic (default) or Live, stored in config; the Settings switch and the panel show it. Run: npm test
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { DEFAULT_LIVE_ENGINE, DEFAULT_VOICE_MODE, DEFAULT_LIVE_MODEL, LIVE_ENGINES, LIVE_ENGINE_WHY, liveEngineOf, setLiveEngine, voiceModeOf, setVoiceMode, liveVoiceOf, setLiveVoice } from '../voicemode.mjs';
import { GEMINI_VOICES } from '../gemini.mjs';

const src = (p) => readFileSync(fileURLToPath(new URL(p, import.meta.url)), 'utf8');

// A fresh config, an old config with no field, or a hand-edited bad value is Classic.
assert.equal(DEFAULT_VOICE_MODE, 'classic');
assert.equal(voiceModeOf({}), 'classic');
assert.equal(voiceModeOf({ voiceMode: 'banana' }), 'classic');
assert.equal(voiceModeOf({ voiceMode: 'live' }), 'live');
assert.equal(DEFAULT_LIVE_MODEL, 'gemini-3.8-live');
// What a Live call runs on: this voice (any model, any voice, no second key) unless Gemini Live was picked. A local
// call needs no Gemini key at all, which is the point of it.
assert.equal(DEFAULT_LIVE_ENGINE, 'local');
assert.equal(liveEngineOf({}), 'local');
assert.equal(liveEngineOf({ liveEngine: 'gemini' }), 'gemini');
assert.equal(liveEngineOf({ liveEngine: 'nope' }), 'local');
assert.deepEqual(LIVE_ENGINES, ['local', 'gemini']);
{
  const c = { liveEngine: 'gemini' };
  assert.equal(setLiveEngine(c, 'local'), true);
  assert.equal(c.liveEngine, 'local');
  assert.equal(setLiveEngine(c, 'gemini'), true);
  assert.equal(c.liveEngine, 'gemini');
  assert.equal(setLiveEngine(c, 'other'), false);
  assert.equal(c.liveEngine, 'gemini');
}
assert.match(LIVE_ENGINE_WHY.local, /any model, any voice/, 'the local call says what it is: whatever they set up');
assert.match(LIVE_ENGINE_WHY.gemini, /Gemini Live call/);

// Picking a mode sets it; a bad pick changes nothing and says so.
const c = {};
assert.equal(setVoiceMode(c, 'live'), true);
assert.equal(c.voiceMode, 'live');
assert.equal(setVoiceMode(c, 'classic'), true);
assert.equal(c.voiceMode, 'classic');
assert.equal(setVoiceMode(c, 'nope'), false);
assert.equal(c.voiceMode, 'classic');

// The Live voice: the configured one, else the one closest to the current look's voice.
assert.equal(liveVoiceOf({ liveVoice: 'Kore' }, 'Charon'), 'Kore');
assert.equal(liveVoiceOf({ liveVoice: null }, 'Charon'), 'Charon');
assert.equal(liveVoiceOf({}, 'Puck'), 'Puck');
// Picking the Live voice saves a prebuilt one to liveVoice (what a Live call reads); anything else changes nothing.
const lv = {};
assert.equal(setLiveVoice(lv, 'Puck', GEMINI_VOICES), true);
assert.equal(liveVoiceOf(lv, 'Charon'), 'Puck');
assert.equal(setLiveVoice(lv, 'Nobody', GEMINI_VOICES), false);
assert.equal(lv.liveVoice, 'Puck');

// Wiring (sidekick.mjs runs at import, so it is read as text): defaults, menu pick that saves, panel state, panel row.
const side = src('../sidekick.mjs'), panel = src('../../../panel/panel.js');
assert.match(side, /voiceMode: DEFAULT_VOICE_MODE/);
assert.match(side, /liveVoice: null/);
assert.match(side, /liveModel: DEFAULT_LIVE_MODEL/);
const branch = side.match(/\/\^voicemode_\(classic\|live\)\$\/\.test\(id\)\)[^\n]*/)?.[0] ?? '';
assert.match(branch, /switchVoiceMode\(id\.slice\(10\)\)/, 'the menu pick goes through switchVoiceMode');
const sw = side.slice(side.indexOf('function switchVoiceMode(mode)'), side.indexOf('\n}\n', side.indexOf('function switchVoiceMode(mode)')));
assert.match(sw, /setVoiceMode\(config, mode\)/);
assert.match(sw, /saveConfig\(\)/);
assert.match(sw, /menu\(\)/);
assert.match(side, /voiceMode: voiceModeOf\(config\)/, 'panelState reports the active mode');
assert.match(panel, /picks\('Voice mode', \[\['classic', 'Classic'\], \['live', 'Live'\]\], state\.voiceMode/);
assert.match(panel, /act\(`voicemode_\$\{x\}`\)/);
// The same page picks what a Live call runs on: this voice (default) or Gemini Live, and says a Gemini key is needed.
assert.match(panel, /picks\('Live voice', \(state\.liveEngines \?\? \[\]\)/, 'the Speaking page offers both kinds of call');
assert.match(panel, /act\(`liveengine_\$\{x\}`\)/);
assert.match(panel, /state\.liveEngine === 'gemini' && !state\.geminiLiveKey/, 'Gemini Live says where its key comes from');
assert.match(side, /\/\^liveengine_\(local\|gemini\)\$\/\.test\(id\)\) switchLiveEngine\(id\.slice\(11\)\)/, 'the picker goes through switchLiveEngine');
// Setup's "Give me a brain" step asks Classic or Live first: the pick goes through switchVoiceMode, obState reports it,
// Live opens the Gemini key field (and Continue needs that key), and Classic's sign-in row has a Gemini card.
const guide = src('../../../onboarding/onboarding.js'), page = src('../../../onboarding/index.html');
assert.match(side, /m\.type === 'ob_voicemode'\) \{ switchVoiceMode\(m\.mode\); obState\(\); \}/, 'the setup pick saves through switchVoiceMode');
const ob = side.slice(side.indexOf('function obState()'), side.indexOf('\n}\n', side.indexOf('function obState()')));
assert.match(ob, /voiceMode: voiceModeOf\(config\)/, 'obState reports the mode, so setup starts on the saved one');
assert.match(page, /id="ai-version" role="radiogroup"/);
assert.match(page, /class="providers" id="providers"/, 'three sign-in cards a row, not two');
assert.match(guide, /send\(\{ type: 'ob_voicemode', mode: id \}\)/);
assert.match(guide, /\['classic', 'Classic', 'Type or talk, any AI you have'\], \['live', 'Live', 'Talk out loud in real time'\]/,
  'Live is not sold as Gemini-only: this voice needs no Gemini key');
assert.match(guide, /ai\.engine\(\) === 'gemini' \? ai\.geminiOn\(\) : !!state\?\.connected/, 'the step can go on from Live on this voice alone');
assert.match(guide, /ver: \(\) => ai\.version \?\? \(state\?\.voiceMode === 'live' \? 'live' : 'classic'\)/, 'Classic unless Live was saved');
assert.match(guide, /ready: \(\) => \(ai\.ver\(\) !== 'live' \? !!state\?\.connected : ai\.engine\(\) === 'gemini' \? ai\.geminiOn\(\) : !!state\?\.connected\)/,
  'Live continues on a Gemini key when it is Gemini Live, and on the brain alone when it is this voice');
assert.match(guide, /if \(live\) ai\.key = ai\.engine\(\) === 'gemini' \? 'gemini' : ai\.key === 'gemini' \? null : ai\.key;/,
  'Gemini Live shows the Gemini key field straight away; this voice closes it');
assert.match(guide, /\.\.\.\(gem \? \[ai\.geminiCard\(gem\)\] : \[\]\)/, 'Classic lists a Gemini card after the sign-ins');
assert.match(guide, /name: 'ai',[^\n]*ready: \(\) => ai\.ready\(\)/);
assert.match(guide, /'sizes', 'ai-version', 'ai-live-engine'\]\)/, 'arrow keys move between Classic and Live');
// Setup's "How should I reply?" step in Live: no Text or Voice pick, Continue on, and the voice picker saves the Live
// voice (ob_livevoice → setLiveVoice → config.liveVoice, which the Live call reads), shown from obState's liveVoice.
assert.match(side, /m\.type === 'ob_livevoice'\) \{ if \(setLiveVoice\(config, m\.voice, GEMINI_VOICES\)\) saveConfig\(\); obState\(\); \}/);
assert.match(ob, /liveVoice: liveVoiceOf\(config, geminiVoice\(\)\)/, 'obState reports the voice Live speaks in');
assert.match(side, /voice: liveVoiceOf\(config, geminiVoice\(\)\), tools, system: liveSystem/, 'a Gemini Live call speaks in that same voice');
// Step 2's other pick: how a Live call runs, saved with ob_liveengine. This voice is the default and the one that needs
// nothing else (no Gemini key); Gemini Live opens the Gemini key field.
assert.match(page, /id="ai-live-engine" role="radiogroup"/);
assert.match(guide, /send\(\{ type: 'ob_liveengine', engine: id \}\)/);
assert.match(guide, /\['local', 'This voice', 'Free and unlimited[^']*'\], \['gemini', 'Gemini Live', 'Speech to speech, needs a Gemini key and its quota'\]/);
assert.match(LIVE_ENGINE_WHY.local, /Free and unlimited/, 'the local call is the free, unlimited one');
assert.match(side, /m\.type === 'ob_liveengine'\) \{ switchLiveEngine\(String\(m\.engine \?\? ''\)\); obState\(\); \}/, 'the setup pick saves through switchLiveEngine');
assert.match(ob, /liveEngine: liveEngineOf\(config\), liveEngines: LIVE_ENGINES/, 'obState reports it, so setup starts on the saved one');

assert.match(guide, /ready: \(\) => replies\.live\(\) \|\| replies\.mode\(\) === 'text' \|\| replies\.on\(\)/, 'Live continues straight away');
assert.match(guide, /if \(replies\.live\(\)\) return replies\.renderLive\(\);/);
const rl = guide.slice(guide.indexOf('renderLive() {'), guide.indexOf('choose(id) {'));
assert.match(rl, /\$\('replies'\)\.hidden = true;/, 'Live hides Text only and Voice + text');
assert.match(rl, /\['tts-row', 'studio-row', 'fish-form', 'fish-change'\]/, 'and the services and key field');
assert.match(rl, /\$\('gvoice'\)\.value = state\.liveVoice/);
assert.match(guide, /if \(replies\.live\(\)\) \{ state\.liveVoice = v; send\(\{ type: 'ob_livevoice', voice: v \}\); \}/);
assert.match(page, /<p class="lead" id="voice-lead">/);
assert.match(src('../../../onboarding/onboarding.css'), /\.rows\[hidden\] \{ display: none; \}/, 'Live hides the mic rows (a grid ignores hidden)');
console.log('voice mode tests: passed');
