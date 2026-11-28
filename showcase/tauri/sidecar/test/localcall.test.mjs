// A Live call without Gemini Live (liveturn.mjs): their words go through the usual brain, her reply is said in the
// voice they picked, and the mic opens by itself when she's finished. No key, no socket, no Live quota: the call's
// turns on their own, with the fake ask/talking/listen standing in for the app. Run: npm test
import assert from 'node:assert/strict';
import { createLocalLive, reasonFor, LISTEN_SETTLE_MS, SAID_CAP_MS } from '../liveturn.mjs';
import { DEFAULT_LIVE_ENGINE, liveEngineOf, setLiveEngine } from '../voicemode.mjs';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 2000) => {
  const t0 = Date.now();
  while (!fn()) { if (Date.now() - t0 > ms) throw new Error('timed out'); await wait(5); }
};

// The call's brain and voice, as the app wires them: ask returns the reply, talking says whether it's still going
// out, and listen records the mic opening and closing.
const setup = ({ answer = async () => 'Fine, thank you.', speechMs = 20, onAsk } = {}) => {
  const events = [], listens = [];
  // Her voice: it starts when she answers and finishes speechMs later (the app's speech layer, and its overlay saying
  // the reply is done).
  let speaking = false, until = 0;
  const call = createLocalLive({
    emit: (e) => events.push(e),
    ask: async (text) => { onAsk?.(text); speaking = true; until = Date.now() + speechMs; return answer(text); },
    said: async () => { while (Date.now() < until) await wait(5); speaking = false; },
    listen: (on) => listens.push(on),
    stopVoice: () => { speaking = false; until = 0; },
  });
  return { call, events, listens, states: () => events.filter((e) => e.type === 'state').map((e) => e.state) };
};

{ // The engine: Local unless Gemini Live was picked, and a bad value is Local (the one that always works).
  assert.equal(DEFAULT_LIVE_ENGINE, 'local');
  assert.equal(liveEngineOf({}), 'local');
  assert.equal(liveEngineOf({ liveEngine: 'nope' }), 'local');
  assert.equal(liveEngineOf({ liveEngine: 'gemini' }), 'gemini');
  const c = {};
  assert.equal(setLiveEngine(c, 'gemini'), true);
  assert.equal(c.liveEngine, 'gemini');
  assert.equal(setLiveEngine(c, 'local'), true);
  assert.equal(c.liveEngine, 'local');
  assert.equal(setLiveEngine(c, 'socket'), false);
  assert.equal(c.liveEngine, 'local');
}

{ // Opening a call: connecting then listening, and the mic opens at once for their first words.
  const { call, listens, states } = setup();
  await call.start();
  assert.deepEqual(states(), ['connecting', 'listening']);
  assert.deepEqual(listens, [true], 'the mic opens at once');
  assert.equal(call.quiet(), true, 'nothing going on: their turn');
  call.stop();
  assert.deepEqual(listens, [true, false], 'hanging up closes the mic');
  assert.equal(call.state, 'closed');
}

{ // A turn: their words, her reply, then the mic opens again by itself (no key press, no chord).
  const asked = [];
  const { call, events, listens } = setup({ onAsk: (t) => asked.push(t) });
  await call.start();
  const answered = await call.heard('How are you?');
  assert.equal(answered, true, 'she answered');
  assert.deepEqual(asked, ['How are you?'], 'their words went through the usual pipeline');
  assert.deepEqual(events.filter((e) => e.type === 'caption').map((e) => [e.who, e.text]), [['user', 'How are you?'], ['jarvis', 'Fine, thank you.']]);
  assert.ok(events.some((e) => e.type === 'turn'), 'their turn is reported');
  assert.ok(events.some((e) => e.type === 'state' && e.state === 'speaking'));
  // The reply's voice finishes (the app's said()): the mic comes back.
  await until(() => call.state === 'listening', 3000);
  assert.deepEqual(listens, [true, false, true], 'closed for the take, open again after her reply');
  assert.equal(call.quiet(), true);
  call.stop();
}

{ // Talking over her: the reply stops, and their new turn is the one that counts (the old reply is dropped).
  let release;
  const slow = new Promise((r) => { release = r; });
  const { call, events, listens } = setup({ answer: async (t) => (t.startsWith('Tell me') ? slow : 'It is nine.') });
  await call.start();
  const first = call.heard('Tell me a long story');
  await wait(10);
  assert.equal(call.state, 'thinking', 'she is still thinking about the first one');
  const second = call.heard('Stop, what time is it?');
  assert.ok(events.some((e) => e.type === 'interrupted'), 'cutting in is reported (her voice stops)');
  assert.equal(await second, true, 'their new turn is answered');
  release('A long story, told at last.');
  assert.equal(await first, false, 'the reply they talked over is dropped (never said)');
  await until(() => call.state === 'listening', 3000);
  assert.equal(listens.filter(Boolean).length, 2, 'their take, then the mic back once her answer was said');
  assert.ok(!events.some((e) => e.type === 'caption' && /told at last/.test(e.text)), 'the dropped reply never reached the screen');
  call.stop();
}

{ // Nothing to say (the brain failed): the call keeps listening instead of dead air.
  const { call, listens } = setup({ answer: async () => '' });
  await call.start();
  assert.equal(await call.heard('Mumble'), false);
  assert.equal(call.state, 'listening');
  assert.deepEqual(listens, [true, false, true]);
  call.stop();
}

{ // A failure that ends the call (no key, out of quota): one error, and the card's reason.
  const { call, events } = setup({ answer: async () => { throw Object.assign(new Error('RESOURCE_EXHAUSTED: quota'), { code: 'quota' }); } });
  await call.start();
  await call.heard('Hello');
  const err = events.find((e) => e.type === 'error');
  assert.equal(err?.reason, 'quota');
  assert.equal(call.state, 'closed');
}

{ // News from a background agent is said out loud at a quiet moment, and false while she's busy (the desk keeps it).
  const { call, events } = setup({ answer: async () => 'Here you go.' });
  await call.start();
  assert.equal(call.news('Your agent finished the report.'), true, 'quiet: said now');
  assert.ok(events.some((e) => e.type === 'caption' && e.who === 'jarvis' && /finished the report/.test(e.text)));
  await call.heard('One more thing');
  assert.equal(call.news('Later news'), false, 'busy: kept for later');
  await until(() => call.state === 'listening', 3000);
  assert.equal(call.news('Later news'), true, 'quiet again: said');
  call.stop();
}

{ // Only a Gemini call has a mic stream and pushed pictures: the local call says so, so nothing is silently dropped.
  const { call } = setup();
  assert.equal(call.look(), false);
  assert.equal(call.pushAudio(), undefined);
  assert.equal(typeof call.pushImage, 'function');
}

{ // The wake word never opens a call on top of the call it just heard (her own last word needs a moment).
  const { call } = setup();
  assert.equal(call.wakeOk(), true, 'no call: the wake word may open one');
  await call.start();
  assert.equal(call.wakeOk(), false, 'a call is open');
  await call.heard('Hi');
  await until(() => call.state === 'listening', 3000);
  call.stop();
  assert.ok(LISTEN_SETTLE_MS > 0 && SAID_CAP_MS > 1000);
}

{ // A request's failures in the card's words: quotaless limits, a missing key, a dead network.
  assert.equal(reasonFor(new Error('429 resource_exhausted')), 'quota');
  assert.equal(reasonFor(new Error('No Gemini key: add one on the keys card')), 'key');
  assert.equal(reasonFor(Object.assign(new Error('fetch failed'), { code: 'ENOTFOUND' })), 'network');
  assert.equal(reasonFor(new Error('something odd')), 'brain');
}

{ // The engine is a setting the app saves like the mode, and the panel shows it: the Speaking page's picker.
  assert.ok(DEFAULT_LIVE_ENGINE === 'local', 'the usual brain and voice is the default');
}
