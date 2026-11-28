// Sound for the local voices: 16-bit mono PCM that the overlay can play, the little that changes it (loudness,
// trimming, resampling) and eSpeak NG, the built-in voice that needs nothing but the program itself.
import { spawn } from 'node:child_process';

/** How far the overlay's speakers can be pushed (the loudest sample of 16-bit PCM). */
const CLIP = 32767;

/** Float samples (-1…1, as most engines return them) → 16-bit little-endian PCM. */
export function pcmFromFloat(samples, gain = 1) {
  const out = Buffer.allocUnsafe(samples.length * 2);
  for (let i = 0; i < samples.length; i++) {
    const v = Math.max(-1, Math.min(1, samples[i] * gain));
    out.writeInt16LE(Math.round(v * CLIP), i * 2);
  }
  return out;
}

/** 16-bit PCM → float samples, for the few things that need them. */
export function floatFromPcm(pcm) {
  const n = Math.floor(pcm.length / 2);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = pcm.readInt16LE(i * 2) / 32768;
  return out;
}

/** A reply's loudness, so a quiet voice can be lifted (and a loud one left alone), never clipped. */
export function normalize(pcm, target = 0.6) {
  const s = new Int16Array(pcm.buffer.slice(pcm.byteOffset, pcm.byteOffset + (pcm.byteLength & ~1)));
  let peak = 0;
  for (let i = 0; i < s.length; i++) peak = Math.max(peak, Math.abs(s[i]));
  if (!peak || peak / CLIP >= target) return pcm;
  const gain = (target * CLIP) / peak;
  const out = Buffer.from(s.buffer.slice(0));
  for (let i = 0; i < s.length; i++) out.writeInt16LE(Math.max(-CLIP, Math.min(CLIP, Math.round(s[i] * gain))), i * 2);
  return out;
}

/** Silence trimmed from both ends (a little kept), so a reply starts the moment it plays. */
export function trim(pcm, rate, { loud = 400, pad = 0.04 } = {}) {
  const s = new Int16Array(pcm.buffer.slice(pcm.byteOffset, pcm.byteOffset + (pcm.byteLength & ~1)));
  let a = 0, b = s.length - 1;
  while (a < s.length && Math.abs(s[a]) < loud) a++;
  if (a === s.length) return pcm; // nothing loud in it: left as it is
  while (b > a && Math.abs(s[b]) < loud) b--;
  const keep = Math.round(rate * pad);
  return Buffer.from(s.slice(Math.max(0, a - keep), Math.min(s.length, b + 1 + keep)).buffer);
}

/** Mono at another rate by linear interpolation (enough for speech at 8–48 kHz). */
export function resample(pcm, from, to) {
  if (!from || !to || from === to) return pcm;
  const src = new Int16Array(pcm.buffer.slice(pcm.byteOffset, pcm.byteOffset + (pcm.byteLength & ~1)));
  const n = Math.max(1, Math.round((src.length * to) / from));
  const out = Buffer.allocUnsafe(n * 2);
  for (let i = 0; i < n; i++) {
    const at = (i * from) / to, i0 = Math.floor(at), i1 = Math.min(src.length - 1, i0 + 1), f = at - i0;
    out.writeInt16LE(Math.round(src[i0] * (1 - f) + src[i1] * f), i * 2);
  }
  return out;
}

/** A WAV file from 16-bit PCM, for the CLI's audition and for saving a sample. */
export function toWav(pcm, rate, channels = 1) {
  const head = Buffer.alloc(44);
  head.write('RIFF', 0); head.writeUInt32LE(36 + pcm.length, 4); head.write('WAVE', 8);
  head.write('fmt ', 12); head.writeUInt32LE(16, 16); head.writeUInt16LE(1, 20); head.writeUInt16LE(channels, 22);
  head.writeUInt32LE(rate, 24); head.writeUInt32LE(rate * channels * 2, 28); head.writeUInt16LE(channels * 2, 32);
  head.writeUInt16LE(16, 34); head.write('data', 36); head.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([head, pcm]);
}

/** The parts of a WAV file eSpeak writes that matter here: its samples, rate and channels. */
export function parseWav(buf) {
  if (buf.length < 12 || buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') return null;
  let at = 12, rate = 0, channels = 1, bits = 16, data = null;
  while (at + 8 <= buf.length) {
    const id = buf.toString('ascii', at, at + 4), size = buf.readUInt32LE(at + 4), body = at + 8;
    if (id === 'fmt ' && body + 16 <= buf.length) {
      channels = buf.readUInt16LE(body + 2);
      rate = buf.readUInt32LE(body + 4);
      bits = buf.readUInt16LE(body + 14);
    } else if (id === 'data') { data = buf.subarray(body, Math.min(buf.length, body + size)); break; }
    at = body + size + (size & 1);
  }
  if (!data || !rate || bits !== 16 || channels < 1) return null;
  // Down to mono: eSpeak writes one channel, but a wrapper on some systems writes two.
  if (channels === 1) return { pcm: Buffer.from(data), rate };
  const n = Math.floor(data.length / (2 * channels)), out = Buffer.allocUnsafe(n * 2);
  for (let i = 0; i < n; i++) {
    let sum = 0;
    for (let c = 0; c < channels; c++) sum += data.readInt16LE((i * channels + c) * 2);
    out.writeInt16LE(Math.round(sum / channels), i * 2);
  }
  return { pcm: out, rate };
}

/** eSpeak NG's program name on each system (macOS gets it from Homebrew). */
export const ESPEAK_NAMES = ['espeak-ng', 'espeak'];
export const ESPEAK_INSTALL = {
  darwin: 'brew install espeak-ng',
  win32: 'winget install eSpeak-NG.eSpeak-NG',
  linux: 'sudo apt install espeak-ng (or your distribution\'s package)',
};

/**
 * Speaks `text` with eSpeak NG into 16-bit mono PCM at `rate`. → { ok, pcm, rate, reason, detail }.
 * `exec`: (cmd, args, input) => { code, stdout, stderr }, so tests never spawn anything.
 */
export function espeak(text, { rate = 24000, voice = 'en-us', speed = 165, pitch = 48, exec } = {}) {
  const words = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (!words) return Promise.resolve({ ok: false, reason: 'empty' });
  const args = ['-v', String(voice || 'en-us'), '-s', String(Math.max(80, Math.min(450, speed))), '-p', String(Math.max(0, Math.min(99, pitch))), '--stdout', words];
  const tryOne = (cmd) => exec(cmd, args).then((r) => {
    if (r.code === -1 || r.code === 127) return { missing: true };
    if (r.code !== 0) return { ok: false, reason: 'error', detail: String(r.stderr ?? '').slice(0, 300) };
    const wav = parseWav(Buffer.isBuffer(r.stdout) ? r.stdout : Buffer.from(String(r.stdout), 'binary'));
    if (!wav) return { ok: false, reason: 'output', detail: 'eSpeak wrote no sound' };
    return { ok: true, pcm: resample(wav.pcm, wav.rate, rate), rate };
  });
  return ESPEAK_NAMES.reduce((p, cmd) => p.then((r) => (r && !r.missing ? r : tryOne(cmd).catch((e) => ({ ok: false, reason: 'error', detail: String(e).slice(0, 200) })))), Promise.resolve(null))
    .then((r) => (r?.missing ? { ok: false, reason: 'missing' } : r ?? { ok: false, reason: 'missing' }));
}

/** Runs a program and collects its output (espeak's WAV on stdout); never rejects. */
export const runForOutput = (cmd, args, input = '', timeout = 20_000) => new Promise((res) => {
  let p;
  try { p = spawn(cmd, args, { windowsHide: true, stdio: [input ? 'pipe' : 'ignore', 'pipe', 'pipe'] }); } catch (e) { return res({ code: -1, stdout: Buffer.alloc(0), stderr: String(e) }); }
  const out = [], err = [];
  const t = setTimeout(() => p.kill(), timeout);
  p.stdout?.on('data', (d) => out.push(d));
  p.stderr?.on('data', (d) => err.push(d));
  p.on('error', (e) => { clearTimeout(t); res({ code: -1, stdout: Buffer.alloc(0), stderr: String(e) }); });
  p.on('close', (code) => { clearTimeout(t); res({ code, stdout: Buffer.concat(out), stderr: Buffer.concat(err).toString('utf8') }); });
  if (input) { p.stdin.on('error', () => {}); p.stdin.end(input); }
});

/** Whether eSpeak NG is somewhere on this computer (runs `--version`). */
export async function hasEspeak(exec = runForOutput) {
  for (const cmd of ESPEAK_NAMES) {
    const r = await exec(cmd, ['--version']);
    if (r.code === 0) return { ok: true, cmd, version: String(r.stdout).trim().split('\n')[0].slice(0, 60) };
  }
  return { ok: false };
}

/** The command that plays a WAV file out loud on this system (the CLI's `--say` audition). */
export const playerFor = (platform = process.platform) => (platform === 'darwin' ? ['afplay'] : platform === 'win32'
  ? ['powershell', ['-NoProfile', '-Command', '(New-Object Media.SoundPlayer $env:JARVIS_WAV).PlaySync()']]
  : ['aplay', ['-q']]);
