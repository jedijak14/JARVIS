// Kokoro, from the sidecar's side (kokoro.mjs has the model, the scan and the install): a worker process holds
// the model, and this keeps it warm, restarts it after a crash and turns its slices into one stream per sentence.
//
// The overlay plays 16-bit mono PCM at a rate it's told, so Kokoro's 24 kHz is resampled to whatever the rest of
// Jarvis's audio plays at (`rate`) and normalised: the PCM handed on has the same shape as every other voice's.
import { fork } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalize, resample } from './audio.mjs';
import { DEFAULT_VOICE, VOICES, VOICE_RATE } from './kokoro.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));

/** The worker's own file (JARVIS_KOKORO_WORKER overrides it; tests point it at a fake). */
export const workerPath = (dir = here) => process.env.JARVIS_KOKORO_WORKER || path.join(dir, 'kokoro-worker.mjs');

/**
 * One reply's voice: say() as sentences come, then end(). Sentences queue in the worker (one at a time), so
 * they're spoken in order without waiting for one another's audio.
 */
export class KokoroVoice {
  constructor({ engine, voice = DEFAULT_VOICE, speed = 1, onAudio, onEnd, onError, onBegin }) {
    Object.assign(this, { engine, voice, speed, onAudio, onEnd, onBegin: onBegin ?? (() => {}) });
    this.onError = onError;
    this.state = 'new';
    this.heard = false;
    this.waiting = new Set(); // sentence ids not finished yet
    this.pendingEnd = false;
  }

  open() { this.engine.take(this); return this; }

  say(text) {
    if (this.state === 'done') return;
    const clean = String(text ?? '').trim();
    if (!clean) return;
    const id = this.engine.speak(clean, { voice: this.voice, speed: this.speed, to: this });
    // Queued in the worker: held until its `done` arrives, even when that came before this line ran.
    if (id) this.waiting.add(id);
    if (this.engine.finished(id)) this.done(id);
  }

  end() {
    if (this.state === 'done' || this.pendingEnd) return;
    this.pendingEnd = true;
    if (!this.waiting.size) this.finish();
  }

  abort() {
    if (this.state === 'done') return;
    this.state = 'done';
    for (const id of this.waiting) this.engine.stop(id);
    this.waiting.clear();
    this.engine.drop(this);
  }

  /** A sentence's audio, from the engine. */
  audio(pcm, rate) {
    if (this.state === 'done') return;
    if (!this.heard) { this.heard = true; this.onBegin?.(); }
    this.onAudio?.(pcm, rate);
  }

  /** A sentence finished; a failed one counts as finished (the engine logs why). */
  done(id) {
    if (!this.waiting.delete(id)) return;
    if (!this.waiting.size && this.pendingEnd) this.finish();
  }

  finish() {
    if (this.state === 'done') return;
    this.state = 'done';
    this.engine.drop(this);
    this.onEnd?.();
  }

  fail(err) {
    if (this.state === 'done') return;
    this.state = 'done';
    this.engine.drop(this);
    this.onError?.(err);
  }
}

/**
 * The model in a worker process, loaded once and kept.
 * opts: { dir (where kokoro-js is installed), model, dtype, device, rate (audio is resampled to it),
 *         log(kind, data), Fork (for tests), file, execArgv, loadTimeout }
 */
export function createKokoroEngine({ dir, model, dtype = 'q8', device = 'cpu', rate = VOICE_RATE, log = () => {}, Fork = fork, file = workerPath(), execArgv = [], loadTimeout = 10 * 60_000 } = {}) {
  let worker = null, loading = null, loadOk = null, onProgress = null, listener = null;
  let seq = 0;
  const voices = new Map(); // sentence id → the voice taking its audio
  const doneIds = new Set(); // sentences that already finished, in order

  function spawn() {
    const child = Fork(file, [], { stdio: ['ignore', 'inherit', 'inherit', 'ipc'], execArgv });
    child.unref?.();
    child.on?.('message', (m) => onMessage(m));
    child.on?.('error', (e) => log('kokoro_worker_error', { message: String(e?.message ?? e).slice(0, 200) }));
    child.on?.('exit', (code, signal) => {
      if (worker !== child) return; // closed on purpose (a restart is already running)
      worker = null;
      loading = null;
      if (loadOk?.ok) loadOk = { ...loadOk, ok: false, message: `Kokoro's engine stopped (${signal ?? code})` };
      for (const [id, v] of voices) { voices.delete(id); v.fail(Object.assign(new Error(`Kokoro's engine stopped (${signal ?? code})`), { reason: 'crash' })); }
      listener?.({ t: 'load-failed', message: `Kokoro's engine stopped while starting (${signal ?? code})` });
      log('kokoro_exit', { code, signal });
    });
    worker = child;
    return child;
  }

  function onMessage(m) {
    if (!m || typeof m !== 'object') return;
    if (m.t === 'audio') {
      const v = voices.get(m.id);
      if (!v) return;
      const pcm = Buffer.from(String(m.pcm ?? ''), 'base64');
      v.audio(resample(normalize(pcm), Number(m.rate) || VOICE_RATE, rate), rate);
    } else if (m.t === 'done' || m.t === 'failed') {
      if (m.t === 'failed') log('kokoro_sentence_failed', { message: String(m.message ?? '').slice(0, 200) });
      const v = voices.get(m.id);
      voices.delete(m.id);
      doneIds.add(m.id);
      if (doneIds.size > 200) doneIds.delete(doneIds.values().next().value);
      v?.done(m.id);
    } else if (m.t === 'ready') {
      loadOk = { ok: true, voices: Array.isArray(m.voices) ? m.voices : [], device: m.device ?? device };
      loading = null;
      log('kokoro_ready', { voices: loadOk.voices.length, device: loadOk.device });
      listener?.({ t: 'ready' });
    } else if (m.t === 'load-failed') {
      loadOk = { ok: false, message: String(m.message ?? '').slice(0, 400) };
      loading = null;
      log('kokoro_load_failed', { message: loadOk.message });
      listener?.({ t: 'load-failed', message: loadOk.message });
    } else if (m.t === 'load-progress') {
      onProgress?.({ file: String(m.file ?? ''), pct: Number(m.pct) || 0 });
    }
  }

  /** Starts the worker and the model load; resolves once it's ready (or failed). Never rejects. */
  function load(progress = null) {
    onProgress = progress;
    if (loadOk?.ok) return Promise.resolve(loadOk);
    if (loading) return loading;
    loading = new Promise((resolve) => {
      let settled = false;
      const done = (v) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        listener = null;
        resolve(loadOk ?? { ok: false, message: v?.message ?? 'Kokoro did not start' });
      };
      const timer = setTimeout(() => {
        const w = worker;
        worker = null; // so the exit this kill causes is not mistaken for a crash
        done({ message: 'Kokoro took too long to start' });
        try { w?.kill?.(); } catch { /* gone */ }
      }, loadTimeout);
      // NOT unref'd: while a load is pending this promise must keep the process alive, or a run with nothing
      // else to do (the app starting up) could exit before the model is ready.
      listener = (m) => (m.t === 'ready' ? done(null) : done(m));
      try { (worker ?? spawn()).send({ t: 'load', dir, model, dtype, device }); } catch (e) { done({ message: String(e?.message ?? e) }); }
      // A worker that dies before answering, or is killed on the timeout, never reports: the exit handler
      // (and the timeout above) both settle this, so it can't outlive them.
    });
    return loading;
  }

  /** A new sentence for `to` (a KokoroVoice). → its id, or 0 when there's no worker. */
  function speak(text, { voice, speed, to }) {
    if (!worker) return 0;
    const id = `k${++seq}`;
    voices.set(id, to);
    try { worker.send({ t: 'say', id, text, voice, speed }); } catch (e) { voices.delete(id); to.fail(e); }
    return id;
  }

  /** Whether a sentence has already finished (a worker that answers at once, before say()'s caller held its id). */
  const finished = (id) => doneIds.has(id);

  const stop = (id) => { try { worker?.send({ t: 'stop', id }); } catch { /* gone */ } };
  const take = () => {};
  const drop = () => {};

  /** A voice for one reply, its sentences going to onAudio. */
  const inner = { speak, stop, take, drop, finished };
  const voiceFor = (opts) => new KokoroVoice({ engine: inner, ...opts });

  /** One short line with the audio kept, for the Model page's Listen button. */
  function audition(text, voice = DEFAULT_VOICE, speed = 1) {
    return new Promise((resolve) => {
      const chunks = [];
      const v = voiceFor({ voice, speed, onAudio: (pcm) => chunks.push(pcm), onEnd: () => resolve({ ok: true, pcm: Buffer.concat(chunks), rate }), onError: (e) => resolve({ ok: false, message: e.message }) });
      v.open(); v.say(text); v.end();
    });
  }

  return {
    load, speak, stop, take, drop, voiceFor, audition, finished,
    get loaded() { return !!loadOk?.ok; },
    get status() { return loadOk; },
    get voices() { return loadOk?.voices?.length ? loadOk.voices : VOICES.map((v) => v.id); },
    get device() { return loadOk?.device ?? device; },
    /** Starts over with another device or folder (after `npm run kokoro:gpu`, or a new install). */
    restart(opts = {}) {
      if (opts.dir) dir = opts.dir;
      if (opts.device) device = opts.device;
      if (opts.dtype) dtype = opts.dtype;
      loadOk = null; loading = null;
      try { worker?.send({ t: 'bye' }); } catch { /* gone */ }
      worker = null;
      return load(opts.progress ?? null);
    },
    /** Stops the worker (the app is quitting, or Kokoro was turned off). */
    close() {
      try { worker?.send({ t: 'bye' }); worker?.kill?.(); } catch { /* gone */ }
      worker = null; loading = null; loadOk = null;
    },
  };
}
