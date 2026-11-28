// Kokoro: the free, local voice Jarvis recommends. 82M parameters of ONNX, run by onnxruntime on the CPU (or CUDA
// after `npm run kokoro:gpu`), inside its own worker process (kokoro-worker.mjs) so a slow first load or a crash
// never holds up the overlay, the mic or a reply.
//
// Setup is two steps, both here:
//  1. `setup()` finds what's on this computer — Python's kokoro-onnx with its model files, a Kokoro already in the
//     sidecar's node_modules, or the browser build (kokoro-js) with the program already cached in
//     ~/.cache/huggingface — and `install()` fetches what's missing: `npm install kokoro-js@1.2.1` (~250 MB with
//     onnxruntime, 10 packages), then kokoro-js downloads its model files from Hugging Face on the first sentence.
//  2. Nothing else: no key, no account, nothing leaves the computer.
import { existsSync, readdirSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { runForOutput } from './audio.mjs';
import { DATA_DIR } from './datadir.mjs';

/** The model and voice files kokoro-js reads, and where it keeps them (Hugging Face's cache). */
export const MODEL = 'onnx-community/Kokoro-82M-v1.0-ONNX';
export const MODEL_FILES = ['config.json', 'tokenizer.json', 'tokenizer_config.json', 'onnx/model_quantized.onnx', 'voices/af_heart.bin'];
export const VOICES_FILE = 'voices.json';
/** The package and the version pinned for installs (a newer one has to be checked against this code first). */
export const PACKAGE = 'kokoro-js@1.2.1';
export const INSTALL_SIZE = 'about 250 MB';

/** Kokoro's voices: language, gender, and what each one is like, in a line. The first of each language is a good default. */
export const VOICES = [
  { id: 'af_heart', name: 'Heart', lang: 'en-US', gender: 'female', note: 'Warm and clear: the one Jarvis starts with.' },
  { id: 'af_bella', name: 'Bella', lang: 'en-US', gender: 'female', note: 'Bright and energetic.' },
  { id: 'af_nicole', name: 'Nicole', lang: 'en-US', gender: 'female', note: 'Soft, close to the mic.' },
  { id: 'af_sarah', name: 'Sarah', lang: 'en-US', gender: 'female', note: 'Calm and even.' },
  { id: 'af_nova', name: 'Nova', lang: 'en-US', gender: 'female', note: 'Crisp and modern.' },
  { id: 'af_sky', name: 'Sky', lang: 'en-US', gender: 'female', note: 'Light and young.' },
  { id: 'af_aoede', name: 'Aoede', lang: 'en-US', gender: 'female', note: 'Smooth storyteller.' },
  { id: 'af_kore', name: 'Kore', lang: 'en-US', gender: 'female', note: 'Firm and confident.' },
  { id: 'am_fenrir', name: 'Fenrir', lang: 'en-US', gender: 'male', note: 'Deep and steady.' },
  { id: 'am_michael', name: 'Michael', lang: 'en-US', gender: 'male', note: 'A plain, friendly male voice.' },
  { id: 'am_puck', name: 'Puck', lang: 'en-US', gender: 'male', note: 'Playful and quick.' },
  { id: 'am_onyx', name: 'Onyx', lang: 'en-US', gender: 'male', note: 'Low and calm.' },
  { id: 'am_echo', name: 'Echo', lang: 'en-US', gender: 'male', note: 'Easy and relaxed.' },
  { id: 'am_eric', name: 'Eric', lang: 'en-US', gender: 'male', note: 'Businesslike.' },
  { id: 'bf_emma', name: 'Emma', lang: 'en-GB', gender: 'female', note: 'British, precise.' },
  { id: 'bf_isabella', name: 'Isabella', lang: 'en-GB', gender: 'female', note: 'British, soft.' },
  { id: 'bm_george', name: 'George', lang: 'en-GB', gender: 'male', note: 'British butler: the closest to the films.' },
  { id: 'bm_fable', name: 'Fable', lang: 'en-GB', gender: 'male', note: 'British, wry.' },
  { id: 'zf_xiaobei', name: 'Xiaobei', lang: 'zh-CN', gender: 'female', note: 'Mandarin.' },
  { id: 'zm_yunxi', name: 'Yunxi', lang: 'zh-CN', gender: 'male', note: 'Mandarin.' },
  { id: 'jf_alpha', name: 'Alpha', lang: 'ja-JP', gender: 'female', note: 'Japanese.' },
  { id: 'jm_kumo', name: 'Kumo', lang: 'ja-JP', gender: 'male', note: 'Japanese.' },
  { id: 'ff_siwis', name: 'Siwis', lang: 'fr-FR', gender: 'female', note: 'French.' },
  { id: 'ef_dora', name: 'Dora', lang: 'es-ES', gender: 'female', note: 'Spanish (Spain).' },
  { id: 'em_alex', name: 'Alex', lang: 'es-ES', gender: 'male', note: 'Spanish (Spain).' },
  { id: 'if_sara', name: 'Sara', lang: 'it-IT', gender: 'female', note: 'Italian.' },
  { id: 'im_nicola', name: 'Nicola', lang: 'it-IT', gender: 'male', note: 'Italian.' },
  { id: 'pf_dora', name: 'Dora (BR)', lang: 'pt-BR', gender: 'female', note: 'Portuguese (Brazil).' },
  { id: 'pm_alex', name: 'Alex (BR)', lang: 'pt-BR', gender: 'male', note: 'Portuguese (Brazil).' },
  { id: 'hf_alpha', name: 'Alpha (HI)', lang: 'hi-IN', gender: 'female', note: 'Hindi.' },
  { id: 'hm_omega', name: 'Omega (HI)', lang: 'hi-IN', gender: 'male', note: 'Hindi.' },
];
export const DEFAULT_VOICE = 'af_heart';
/** The voices for a language: 'en' or 'en-GB' narrows it, nothing (or an unknown language) gives every voice. */
export const voiceList = (lang) => {
  const want = String(lang ?? '').trim().toLowerCase();
  if (!want) return VOICES;
  const means = (v) => v.lang.toLowerCase() === want || v.lang.toLowerCase().startsWith(`${want}-`) || v.lang.split('-')[0].toLowerCase() === want;
  return VOICES.some(means) ? VOICES.filter(means) : VOICES;
};
export const VOICE_RATE = 24000; // what Kokoro speaks at, for every voice

const here = path.dirname(fileURLToPath(import.meta.url));
/** The sidecar's own folder (dist/ once bundled, the sources in a dev run): where node_modules lives. */
export const installDir = () => here;

/** Where kokoro-js keeps a model it downloaded (Hugging Face's cache for this user), for this model. */
export function cacheDir(env = process.env) {
  // HF_HOME is the cache root itself (what transformers.js reads); the other two point at the `hub/` folder.
  const home = env.HOME || env.USERPROFILE || os.homedir();
  const root = env.HF_HOME
    || env.HUGGINGFACE_HUB_CACHE
    || path.join(env.XDG_CACHE_HOME || path.join(home, '.cache'), 'huggingface', 'hub');
  return path.join(root, `models--${MODEL.replace('/', '--')}`);
}

/** The model's files, under the cache's `blobs` folder (a snapshot points at them). */
export function cachedFiles(dir) {
  const snaps = path.join(dir, 'snapshots');
  const files = [];
  const walk = (d, depth = 0) => {
    if (depth > 6) return;
    let entries = [];
    try { entries = readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p, depth + 1);
      else if (e.isFile()) files.push(p);
    }
  };
  walk(snaps);
  return files;
}

const bytesOf = (file) => { try { return statSync(file).size; } catch { return 0; } };

/** Is the model downloaded (at least the weights, by size)? → { ok, bytes, weights } */
export function modelCached(dir = cacheDir()) {
  const files = cachedFiles(dir);
  const weights = files.filter((f) => f.endsWith('.onnx'));
  const ok = weights.some((f) => bytesOf(f) > 20_000_000);
  const bytes = files.reduce((n, f) => n + bytesOf(f), 0);
  return { ok, bytes, weights: weights.length };
}

/** Is kokoro-js installed under `dir` (a dev copy or a downloaded one)? */
export function moduleInstalled(dir = installDir()) {
  return existsSync(path.join(dir, 'node_modules', 'kokoro-js', 'package.json'))
    && existsSync(path.join(dir, 'node_modules', '@huggingface', 'transformers', 'package.json'));
}

/** Python's kokoro-onnx, with its model files: a Kokoro that's already set up on this computer. */
export async function pythonKokoro(exec = runForOutput, env = process.env) {
  const py = env.JARVIS_PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
  const r = await exec(py, ['-c', 'import kokoro_onnx, sys; print(kokoro_onnx.__version__ if hasattr(kokoro_onnx,"__version__") else "kokoro-onnx")']);
  if (r.code !== 0) return null;
  const version = String(r.stdout).trim().split('\n').pop();
  const root = env.KOKORO_MODEL_DIR || '';
  const hasFiles = root ? existsSync(path.join(root, 'kokoro-v1.0.onnx')) : ['kokoro-v1.0.onnx', 'kokoro-v1.0.int8.onnx', 'voices-v1.0.bin'].every((f) => existsSync(path.join(os.homedir(), f)));
  return { python: py, version, dir: root || os.homedir(), files: hasFiles };
}

/**
 * Everything the setup scan finds, without changing anything: what's installed, what's downloaded, what's ready
 * to speak right now. → { engine, ready, installed, cached, python, node, installable, bytes }
 */
export async function scan({ dir = installDir(), cache = cacheDir(), exec = runForOutput, env = process.env } = {}) {
  const installed = moduleInstalled(dir);
  const cached = modelCached(cache);
  const py = await pythonKokoro(exec, env).catch(() => null);
  const ready = (installed && cached.ok) || !!py?.files;
  return {
    engine: ready ? (installed && cached.ok ? 'kokoro-js' : 'kokoro-onnx') : null,
    ready,
    installed,
    cached: cached.ok,
    bytes: cached.bytes,
    python: py ? { ok: true, version: py.version, files: py.files } : { ok: false },
    node: process.versions.node,
    cacheDir: cache,
    installDir: dir,
    installable: !ready,
  };
}

/**
 * Installs kokoro-js into `dir` by running npm there. → { ok, reason, log }.
 * Kept out of a packaged app's resources folder: `dir` is the sidecar's own folder, which an app bundle makes
 * read-only, so the Model page points JARVIS_KOKORO_DIR somewhere writable there.
 */
export function install({ dir = installDir(), npm = process.platform === 'win32' ? 'npm.cmd' : 'npm', timeout = 20 * 60_000, env = process.env } = {}) {
  const r = spawnSync(npm, ['install', PACKAGE, '--no-audit', '--no-fund', '--save-exact'], {
    cwd: dir, timeout, encoding: 'utf8', windowsHide: true, env: { ...env, npm_config_loglevel: 'error' },
  });
  const log = `${r.stdout ?? ''}\n${r.stderr ?? ''}`.trim().slice(-4000);
  if (r.error) return { ok: false, reason: r.error.code === 'ENOENT' ? 'npm' : 'error', log: String(r.error.message) };
  if (r.status !== 0) return { ok: false, reason: 'error', log };
  if (!moduleInstalled(dir)) return { ok: false, reason: 'error', log: `${log}\nnpm finished but kokoro-js isn't there`.trim() };
  return { ok: true, reason: 'installed', log };
}

/**
 * Pre-downloads the model files through kokoro-js itself (the same download the first sentence does, just now,
 * with progress). Only possible once kokoro-js is installed. → { ok, bytes, log }.
 */
export async function download({ dir = installDir(), onProgress = () => {}, fetchImpl } = {}) {
  if (!moduleInstalled(dir)) return { ok: false, reason: 'module' };
  let KokoroTTS;
  try { ({ KokoroTTS } = await import(path.join(dir, 'node_modules', 'kokoro-js', 'dist', 'kokoro.js'))); } catch { try { ({ KokoroTTS } = await import('kokoro-js')); } catch { return { ok: false, reason: 'module' }; } }
  try {
    let seen = 0;
    await KokoroTTS.from_pretrained(MODEL, {
      dtype: 'q8', device: 'cpu',
      ...(fetchImpl ? { fetch: fetchImpl } : {}),
      progress_callback: (p) => {
        // Hugging Face reports each file's own progress; the total is only known per file, so the caller shows
        // "file x of 5" (see modelProgress) and the bars of each.
        const total = Number(p.total) || 0;
        if (p.status === 'progress' && total) onProgress({ file: p.file, pct: Math.round((Number(p.loaded) || 0) * 100 / total) });
        else if (p.status === 'done' && p.file) seen++;
      },
    });
    return { ok: true, files: seen };
  } catch (e) { return { ok: false, reason: 'download', log: String(e?.message ?? e).slice(0, 500) }; }
}

/** A readable size for the panel ("184 MB"). */
export const sizeLabel = (bytes) => (bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.round(bytes / 1e6)} MB`);

/** The sidecar's data folder for Kokoro's own things (a model it downloads, saved samples). */
export const kokoroDir = () => path.join(DATA_DIR, 'kokoro');
