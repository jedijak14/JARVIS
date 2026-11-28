// The setup scan: what this computer already has, so the first minute isn't spent downloading what's here.
// Each finder runs on its own and never throws: a missing program is an answer, not an error.
//   - local servers on the usual ports: Ollama, LM Studio, vLLM, llama.cpp's server, KoboldCpp, LocalAI
//   - models already on disk: Ollama's blobs, LM Studio's Hub, Hugging Face's cache (GGUF and ONNX)
//   - speech: eSpeak NG (anywhere on PATH), Kokoro (kokoro-js installed, or Python's kokoro-onnx with its files)
//   - the GPU, which decides whether Kokoro's GPU build is worth offering
// Used by the Model page's "Scan this computer", the voice page's Kokoro row, and `jarvis --doctor`.
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { hasEspeak, ESPEAK_INSTALL } from './audio.mjs';
import { scan as kokoroScan, modelCached, moduleInstalled } from './kokoro.mjs';
import { OLLAMA, LMSTUDIO, serverUrl } from './local.mjs';

/** The servers to look for: the two Jarvis knows, then anything else serving an OpenAI-shaped API on the usual ports. */
export const LOCAL_PORTS = [
  { id: 'ollama', label: 'Ollama', baseUrl: OLLAMA.baseUrl, port: 11434, known: true, get: 'ollama.com' },
  { id: 'lmstudio', label: 'LM Studio', baseUrl: LMSTUDIO.baseUrl, port: 1234, known: true, get: 'lmstudio.ai (Developer → Start Server)' },
  { id: 'vllm', label: 'vLLM', baseUrl: 'http://127.0.0.1:8000/v1', port: 8000, known: false, get: 'vllm serve <model>' },
  { id: 'llamacpp', label: 'llama.cpp', baseUrl: 'http://127.0.0.1:8080/v1', port: 8080, known: false, get: 'llama-server -m <model.gguf> --port 8080' },
  { id: 'koboldcpp', label: 'KoboldCpp', baseUrl: 'http://127.0.0.1:5001/v1', port: 5001, known: false, get: 'koboldcpp --port 5001' },
  { id: 'localai', label: 'LocalAI', baseUrl: 'http://127.0.0.1:8081/v1', port: 8081, known: false, get: 'local-ai run' },
  { id: 'textgen', label: 'Text Generation WebUI', baseUrl: 'http://127.0.0.1:5000/v1', port: 5000, known: false, get: 'text-generation-webui --api' },
];

/** Is anything listening on this port of this computer? (Never sends a request: a port that's shut is the common answer, and this is fast.) */
export function portOpen(port, host = '127.0.0.1', timeout = 400) {
  return new Promise((resolve) => {
    const s = net.connect({ port, host });
    const done = (open) => { s.destroy(); resolve(open); };
    s.setTimeout(timeout, () => done(false));
    s.once('connect', () => done(true));
    s.once('error', () => done(false));
  });
}

const MB = (n) => Math.round(n / 1e6);
function dirSize(dir, { limitMs = 1500, maxFiles = 4000 } = {}) {
  const started = Date.now();
  let bytes = 0, files = 0;
  const walk = (d) => {
    if (Date.now() - started > limitMs || files > maxFiles) return;
    let entries = [];
    try { entries = readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.isFile()) { files++; try { bytes += statSync(p).size; } catch { /* gone */ } }
      if (Date.now() - started > limitMs || files > maxFiles) return;
    }
  };
  walk(dir);
  return { bytes, files };
}

/** Models already on this computer, by the program that would load them (counts and sizes, not every list). */
export function onDiskModels(env = process.env) {
  const home = env.HOME || env.USERPROFILE || os.homedir();
  const expand = (p) => String(p).replace(/^~(?=$|[\\/])/, home);
  const out = [];
  const add = (id, label, dir, glob) => {
    if (!dir || !existsSync(dir)) return;
    let names = [];
    try { names = readdirSync(dir).filter((n) => glob.test(n)).slice(0, 400); } catch { return; }
    if (!names.length) return;
    out.push({ id, label, dir, count: names.length, sample: names.slice(0, 4).map((n) => n.replace(/[-_.](q\d.*|gguf|onnx|json)$/i, '')), size: dirSize(dir, { limitMs: 600 }).bytes });
  };
  // OLLAMA_MODELS is the store's root (blobs/ and manifests/ under it); the default already points at blobs/.
  add('ollama', 'Ollama', env.OLLAMA_MODELS ? path.join(expand(env.OLLAMA_MODELS), 'blobs') : path.join(home, '.ollama', 'models', 'blobs'), /\.(gguf|bin)$/i);
  add('lmstudio', 'LM Studio', expand(env.LMSTUDIO_MODELS || path.join(home, '.lmstudio', 'models')), /./);
  add('huggingface', 'Hugging Face cache', expand(env.HF_HOME || path.join(home, '.cache', 'huggingface', 'hub')), /^models--/);
  return out;
}

/** The GPU, for what it can do for Kokoro: CUDA on NVIDIA (onnxruntime-node's GPU build), Metal on Apple silicon. */
export function gpuInfo({ platform = process.platform, arch = process.arch, exec = null, env = process.env } = {}) {
  if (env.JARVIS_KOKORO_DEVICE) return { id: env.JARVIS_KOKORO_DEVICE, label: env.JARVIS_KOKORO_DEVICE === 'cpu' ? 'CPU (chosen)' : env.JARVIS_KOKORO_DEVICE };
  if (platform === 'darwin' && arch === 'arm64') return { id: 'cpu', label: `Apple silicon, ${os.cpus().length} cores`, metal: false };
  const r = exec ? exec('nvidia-smi', ['--query-gpu=name,memory.total', '--format=csv,noheader']) : null;
  if (r && r.code === 0 && String(r.stdout).trim()) {
    const [name, mem] = String(r.stdout).trim().split('\n')[0].split(',').map((s) => s.trim());
    return { id: 'cuda', label: name ? `${name}${mem ? `, ${mem}` : ''}` : 'NVIDIA GPU', cuda: true };
  }
  return { id: 'cpu', label: `CPU, ${os.cpus().length} cores` };
}

/**
 * Everything the scan finds. `exec` runs a program and collects its output (audio.runForOutput by default, a
 * stub in tests). → { local: [...], disk: [...], speech: {...}, kokoro: {...}, gpu, platform, node }
 */
export async function scanComputer({ probe = portOpen, env = process.env, exec, dir, cache, platform = process.platform, arch = process.arch } = {}) {
  // The local servers: only the ones with a port open go on to be asked what they serve (that's catalog/sidecar
  // work; here we only say what's up).
  const local = [];
  for (const s of LOCAL_PORTS) {
    const open = await probe(s.port);
    if (open) local.push({ ...s, open: true });
  }
  const esp = await hasEspeak(exec).catch(() => ({ ok: false }));
  const kok = await kokoroScan({ dir, cache, exec, env }).catch(() => ({ ready: false, installed: false, cached: false }));
  return {
    platform, arch, node: process.versions.node, cpus: os.cpus().length, ram: Math.round(os.totalmem() / 1e9),
    local,
    disk: onDiskModels(env),
    speech: {
      espeak: esp.ok ? { ok: true, version: esp.version } : { ok: false, install: ESPEAK_INSTALL[platform] ?? ESPEAK_INSTALL.linux },
    },
    kokoro: kok,
    gpu: gpuInfo({ platform, arch, exec }),
  };
}

/** One line per find, for `jarvis --doctor` and the panel's summary. */
export function describe(findings) {
  const lines = [];
  if (findings.local.length) lines.push(`Local servers running: ${findings.local.map((s) => `${s.label} (${s.baseUrl})`).join(', ')}`);
  else lines.push('No local server is running (Ollama, LM Studio, vLLM and the rest checked).');
  for (const d of findings.disk) lines.push(`${d.label}: ${d.count} item${d.count === 1 ? '' : 's'} in ${d.dir}${d.size ? ` (${MB(d.size)} MB)` : ''}`);
  lines.push(findings.speech.espeak.ok ? `eSpeak NG: installed (${findings.speech.espeak.version})` : `eSpeak NG: not installed (${findings.speech.espeak.install})`);
  const k = findings.kokoro;
  lines.push(k.ready ? `Kokoro: ready (${k.engine}${k.bytes ? `, ${MB(k.bytes)} MB on disk` : ''})`
    : k.installed ? 'Kokoro: installed, its model downloads on the first sentence'
      : k.cached ? 'Kokoro: its model is downloaded but kokoro-js is not installed'
        : k.python?.ok ? 'Kokoro (Python): kokoro-onnx is installed; point KOKORO_MODEL_DIR at its files' : 'Kokoro: not set up yet (one click in the panel)');
  lines.push(`GPU: ${findings.gpu.label}`);
  return lines;
}

/** The local server a base URL belongs to (for a scan result's Connect button), or a custom one. */
export const localFor = (baseUrl) => LOCAL_PORTS.find((s) => serverUrl(s.baseUrl) === serverUrl(baseUrl)) ?? { id: 'custom', label: 'Local server', baseUrl, known: false };
export { modelCached, moduleInstalled };
