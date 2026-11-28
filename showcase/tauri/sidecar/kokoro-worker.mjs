// Kokoro's own process. kokoro-js loads 82M parameters and ~90 MB of weights through onnxruntime, which takes a
// few seconds and can wedge a busy Node process; here it costs nothing to the reply that's streaming, and a crash
// only costs the next sentence.
//
// Talked to over the parent's IPC channel (kokoro.mjs, KokoroEngine):
//   in:  {t:'load', dir, model, dtype, device}  {t:'say', id, text, voice, speed}  {t:'stop', id}  {t:'bye'}
//   out: {t:'hello'}  {t:'load-progress', file, pct}  {t:'ready', voices, device}  {t:'load-failed', message}
//        {t:'begin', id}  {t:'audio', id, pcm (base64, 16-bit mono), rate}  {t:'done', id}  {t:'failed', id, message}
// `pcm` is sent in slices (about 0.25 s of sound each), so the overlay starts playing while the rest is still
// being made. One sentence at a time, in order; a stopped sentence's slices after the stop are dropped.
import path from 'node:path';
import { pathToFileURL } from 'node:url';

// stdout isn't the app's protocol here: anything a library prints belongs on stderr.
console.log = console.info = (...a) => console.error(...a);
const send = (m) => { try { if (process.connected) process.send(m); } catch { /* the app quit */ } };
process.on('disconnect', () => process.exit(0));

const VOICE_RATE = 24000;
let tts = null, loading = null;
let queue = Promise.resolve();
const stopped = new Set(); // sentence ids the app stopped

async function importKokoro(dir) {
  const local = path.join(dir, 'node_modules', 'kokoro-js', 'dist', 'kokoro.js');
  try { return await import(pathToFileURL(local).href); }
  catch { return await import('kokoro-js'); } // a dev copy resolves through node_modules normally
}

function load({ dir, model, dtype = 'q8', device = 'cpu' }) {
  if (tts) { send({ t: 'ready', voices: voiceIds(), device }); return Promise.resolve({ ok: true }); }
  if (loading) return loading;
  loading = (async () => {
    try {
      const { KokoroTTS } = await importKokoro(dir);
      tts = await KokoroTTS.from_pretrained(model, {
        dtype, device,
        progress_callback: (p) => { if (p.status === 'progress' && p.file) send({ t: 'load-progress', file: p.file, pct: Math.round(Number(p.progress) || 0) }); },
      });
      send({ t: 'ready', voices: voiceIds(), device });
      return { ok: true };
    } catch (e) {
      tts = null;
      const message = String(e?.message ?? e).slice(0, 400);
      send({ t: 'load-failed', message });
      return { ok: false, message };
    } finally { loading = null; }
  })();
  return loading;
}

const voiceIds = () => (tts?.voices && typeof tts.voices === 'object' ? Object.keys(tts.voices).sort() : []);

async function speak({ id, text, voice, speed = 1 }) {
  if (stopped.has(id)) { stopped.delete(id); return; }
  if (!tts) { send({ t: 'failed', id, message: 'the voice model is not loaded yet' }); return; }
  send({ t: 'begin', id });
  let audio;
  try {
    audio = await tts.generate(String(text), { voice: voice || 'af_heart', speed: Number(speed) > 0 ? Number(speed) : 1 });
  } catch (e) {
    send({ t: 'failed', id, message: String(e?.message ?? e).slice(0, 300) });
    return;
  }
  if (stopped.delete(id)) return; // stopped while it was being made
  const samples = audio?.audio instanceof Float32Array ? audio.audio : Float32Array.from(audio?.audio?.toArray?.() ?? audio?.audio ?? []);
  const rate = Number(audio?.sampling_rate) || VOICE_RATE;
  // 16-bit mono, in slices the overlay can play as they arrive.
  const step = Math.max(1, Math.round(rate / 4));
  for (let i = 0; i < samples.length; i += step) {
    if (stopped.delete(id)) return;
    const part = samples.subarray(i, Math.min(samples.length, i + step));
    const pcm = Buffer.allocUnsafe(part.length * 2);
    for (let k = 0; k < part.length; k++) pcm.writeInt16LE(Math.round(Math.max(-1, Math.min(1, part[k])) * 32767), k * 2);
    send({ t: 'audio', id, pcm: pcm.toString('base64'), rate });
  }
  if (!stopped.delete(id)) send({ t: 'done', id });
}

process.on('message', (m) => {
  if (m?.t === 'load') load(m).catch(() => {});
  else if (m?.t === 'say' && m.id) queue = queue.then(() => speak(m)).catch(() => {});
  else if (m?.t === 'stop' && m.id) stopped.add(m.id);
  else if (m?.t === 'bye') process.exit(0);
});
send({ t: 'hello', pid: process.pid, node: process.versions.node });
