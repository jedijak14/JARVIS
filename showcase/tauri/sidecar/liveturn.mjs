// A hands-free call that doesn't need Gemini Live.
//
// Live mode used to be one vendor's socket (live.mjs, Gemini Live) or nothing: one key with its own quota, one list of
// voices, speech-to-speech on one model. Talking hands-free shouldn't cost any of that. This runs the same call on the
// parts Jarvis already has, so it works with whatever they picked for Classic:
//
//   the mic (the recogniser Classic uses: Apple's Speech on a Mac, the voice helper or the browser elsewhere)
//     → the brain: the same prompt, the same tools, the same memory as Classic
//       → the voice they picked (Kokoro, Fish Audio, Gemini, eSpeak NG, VoiceStudio)
//         → the mic opens again by itself, so it's a conversation and not one question at a time
//
// The turns are this file's; everything around them is the app's. It reports what happens in the same shape a Gemini
// call reports it (live.mjs), so the call around it — livecall.mjs: the bubbles, the captions, the memory pass at
// hang-up, cutting in by talking — works for either kind of call unchanged:
//   {type:'state', state}             connecting | listening | thinking | speaking | closed
//   {type:'turn'}                     their new turn
//   {type:'caption', who, text, done} who: user | jarvis; text: that turn so far
//   {type:'interrupted'}              they talked over her: her reply stops, their turn starts
//   {type:'error', reason, message}   reason: key | quota | network | mic | brain; the call is over
//
// ask(text)  a request with what they said (the app's own pipeline: the same one a typed message takes), resolving with
//            the reply's text, or '' when it failed (or it was never answered: another turn took over).
// said()     resolves when the reply being played now has finished (the overlay's voiceOut).
// listen(on) opens or closes the take's mic (the helper's listen/listen_cancel).
// stopVoice() stops her voice at once (cut in, a hang-up).
export const LISTEN_SETTLE_MS = 350; // her last word, then this long, then the mic: a beat, not a pause
export const SAID_CAP_MS = 120_000; // if the overlay never reports the reply said, the mic opens anyway

// A wait that never holds the process open on its own (a call's caps are long, and a hung-up call leaves them behind).
const sleep = (ms) => new Promise((r) => { const t = setTimeout(r, ms); t.unref?.(); });

/** A request's failure in the call's own words (the error card's reasons). */
export function reasonFor(err) {
  const s = `${err?.message ?? err} ${err?.code ?? ''}`;
  if (/quota|resource[ _-]?exhausted|rate[ -]?limit|usage limit|out of credit|credit/i.test(s)) return 'quota';
  if (/api[ _-]?key|permission|unauthori[sz]ed|response: 40[13]\b|\bno (?:gemini |ai |api )?key\b|sign in|log ?in/i.test(s)) return 'key';
  if (/network|fetch failed|ENOTFOUND|ECONN|ETIMEDOUT|timed? ?out|offline|socket/i.test(s)) return 'network';
  return 'brain';
}

/**
 * The call. Everything it needs is the app's; now() is the clock (tests pass their own), and wakeOk() says whether the
 * wake word may open a call (never while one is open, or just after her last word).
 */
export function createLocalLive({ emit, ask, said = async () => true, listen = () => {}, stopVoice = () => {}, now = Date.now, log = () => {} }) {
  let state = 'closed';
  let stopped = true; // the call is hung up
  let turn = 0; // bumped per turn: a reply that finishes after their next turn is dropped
  let awake = 0; // when her voice last finished: the wake word waits a moment after it
  let turns = 0, heardChars = 0, saidChars = 0; // what the log reports at hang-up
  let heardAt = 0; // when she last spoke out loud: her voice needs a moment from there, even before it's playing
  let held = false; // a turn is already in hand (the words that just opened the call): don't open the mic for it
  const setState = (s) => { if (state !== s) { state = s; emit({ type: 'state', state: s }); } };
  const fail = (reason, message) => {
    if (stopped) return;
    stopped = true; turn++;
    try { listen(false); } catch {}
    emit({ type: 'error', reason, message: String(message ?? reason) });
    setState('closed');
  };
  // Their words, for the memory pass at hang-up (livecall keeps the same record from the captions; this is for the log).
  const mic = (on) => { try { listen(on); } catch (err) { fail('mic', err?.message ?? err); } };

  /** Her voice is finished (or there is none): the mic opens for their next words. */
  async function theirTurn(me) {
    heardAt = now();
    // said() is the app's word for it (its overlay says the reply is typed out and played); the cap is for a voice
    // that never reports, or a reply that was stopped: the call still comes back to their turn.
    try { await Promise.race([said(), sleep(SAID_CAP_MS)]); } catch {}
    if (stopped || me !== turn) return;
    awake = now();
    await sleep(LISTEN_SETTLE_MS);
    if (stopped || me !== turn) return;
    setState('listening');
    mic(true);
  }

  return {
    get state() { return state; },
    /**
     * The words that opened this call are already in hand (the take that called open()): start() leaves the mic shut,
     * and heard() takes it from there. Without this the call would open a take of its own and hear nothing.
     */
    hold() { held = true; },
    /** Nothing is going on: not thinking, not talking, and it's their turn. */
    quiet: () => state === 'listening',
    /** Whether the wake word may open a call now: none is open, and her last word has had a moment to finish. */
    wakeOk: () => stopped && now() >= awake + 1000,
    async start() {
      if (!stopped) return;
      stopped = false; turn = 0; turns = heardChars = saidChars = 0; awake = 0;
      const hand = held; held = false;
      setState('connecting');
      setState('listening');
      if (!hand) mic(true); // the words that opened it are the first turn: heard() closes it and answers
      log('local_live_start', { hand });
    },
    stop() {
      if (stopped) return;
      stopped = true; turn++;
      try { listen(false); } catch {}
      try { stopVoice(); } catch {}
      emit({ type: 'interrupted' });
      setState('closed');
      log('local_live_end', { turns, heardChars, saidChars });
    },
    /**
     * What they said, from the recogniser: their turn, her reply, then the mic again. Called with a take's final words.
     * True when she answered.
     */
    async heard(text) {
      const words = String(text ?? '').trim();
      if (stopped || !words) return false;
      // They talked over her: stop her voice, and this take is the new turn (the reply behind it is dropped).
      if (state === 'thinking' || state === 'speaking') {
        emit({ type: 'interrupted' });
        try { stopVoice(); } catch {}
      }
      const me = ++turn;
      turns++; heardChars += words.length;
      mic(false); // this take is done; the next one opens when it's their turn
      emit({ type: 'turn' });
      emit({ type: 'caption', who: 'user', text: words, done: true });
      setState('thinking');
      let reply = '';
      try { reply = String((await ask(words)) ?? ''); } catch (err) { fail(reasonFor(err), err?.message ?? err); return false; }
      if (stopped || me !== turn) return false;
      reply = reply.trim();
      if (!reply) { setState('listening'); mic(true); return false; } // nothing to say: back to listening
      saidChars += reply.length;
      emit({ type: 'caption', who: 'jarvis', text: reply, done: true });
      setState('speaking');
      theirTurn(me); // her voice is the app's; the mic comes back when it's finished
      return true;
    },
    /** Only a Gemini call takes a picture pushed into it: here a look is a normal request (the app's own way). */
    look() { return false; },
    pushImage() {},
    pushAudio() {},
    /** A background agent's news, said out loud at a quiet moment. False: not quiet now (the app keeps it for later). */
    news(text) {
      const line = String(text ?? '').trim();
      if (stopped || !line || state !== 'listening') return false;
      const me = ++turn;
      saidChars += line.length;
      emit({ type: 'caption', who: 'jarvis', text: line, done: true });
      setState('speaking');
      theirTurn(me);
      return true;
    },
    /** What the call did, for the log (no words: counts only). */
    stats: () => ({ turns, heardChars, saidChars }),
  };
}
