// Kokoro: the free, local voice Jarvis recommends. 82M parameters of ONNX, run by onnxruntime on the CPU (or CUDA
// after `npm run kokoro:gpu`), inside its own worker process (kokoro-worker.mjs) so a slow first load or a crash
// never holds up the overlay, the mic or a reply.
//
// Setup is two steps, both here:
//  1. `setup()` finds what's on this computer — Python's kokoro-onnx with its model files, a Kokoro already in the
//     sidecar's node_modules, or the browser build (kokoro-js) with the program already cached in
//     ~/.cache/huggingface — and `install()` fetches what's missing: kokoro-js@1.2.1 and its dependencies (~330 MB
//     with onnxruntime), through npm when this computer has one and straight from the npm registry when it doesn't
//     (what a packaged app does: it ships Node.js, not npm). Then kokoro-js downloads its model from Hugging Face.
//  2. Nothing else: no key, no account, nothing leaves the computer.
import { existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { gunzipSync as gunzip } from 'node:zlib';
import { runForOutput } from './audio.mjs';
import { DATA_DIR } from './datadir.mjs';

/** The model and voice files kokoro-js reads, and where it keeps them (Hugging Face's cache). */
export const MODEL = 'onnx-community/Kokoro-82M-v1.0-ONNX';
export const MODEL_FILES = ['config.json', 'tokenizer.json', 'tokenizer_config.json', 'onnx/model_quantized.onnx', 'voices/af_heart.bin'];
export const VOICES_FILE = 'voices.json';
/** The package and the version pinned for installs (a newer one has to be checked against this code first). */
export const PACKAGE = 'kokoro-js@1.2.1';
/** The npm registry the installers read (KOKORO_NPM_REGISTRY overrides it, for a mirror). */
export const REGISTRY = 'https://registry.npmjs.org';
/**
 * Left out on purpose: `onnxruntime-web` is the browser build of the engine (Kokoro here runs the Node one). Everything
 * else a package asks for is read from its own tarball metadata, so a version bump can't silently leave something out.
 * `sharp` can't be skipped even though a voice makes no pictures: @huggingface/transformers imports it on Node before
 * anything else runs, so its platform build has to be there (platformOk picks the right one).
 */
export const SKIP_PACKAGES = ['onnxruntime-web'];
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
/**
 * The sidecar's own folder (dist/ once bundled, the sources in a dev run): where node_modules lives by default, so a
 * dev run installs beside the sources. The app doesn't use this: its resources folder is read-only, so sidekick.mjs
 * passes ~/Jarvis/Data/kokoro instead (his JARVIS_KOKORO_DIR still wins).
 */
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

/** `name@range` → { name, range }: the scoped form splits at the last @, a plain one at the first. */
export function splitSpec(spec) {
  const s = String(spec ?? '').trim();
  if (s.startsWith('@')) {
    const i = s.indexOf('@', 1);
    return i === -1 ? { name: s, range: '' } : { name: s.slice(0, i), range: s.slice(i + 1) };
  }
  const i = s.indexOf('@');
  return i === -1 ? { name: s, range: '' } : { name: s.slice(0, i), range: s.slice(i + 1) };
}

/** '1.2.3', '1.2.3-beta.1', '1.2' → [major, minor, patch, prerelease]; null when it isn't a version. */
export function parseVersion(v) {
  const m = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?/.exec(String(v ?? '').trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3]), m[4] ?? ''] : null;
}

/** Whether a version is at least another (a release beats any prerelease of itself, as npm has it). */
function cmpVersion(a, b) {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] - b[i];
  if (a[3] === b[3]) return 0;
  if (!a[3]) return 1;
  if (!b[3]) return -1;
  return a[3] < b[3] ? -1 : 1;
}

/** One comparator ('^1.2.3', '~1.2', '>=1.0.0', '1.x', '*') as the version checks it stands for. */
function comparatorsFor(range) {
  const r = String(range ?? '').trim();
  if (!r || r === '*' || r === 'x' || r === 'latest') return [];
  const set = [];
  for (const part of r.split(/\s+/)) {
    const m = /^(\^|~>?|>=|<=|>|<|=)?v?(\d+|[xX*])(?:\.(\d+|[xX*]))?(?:\.(\d+|[xX*]))?/.exec(part);
    if (!m) continue; // a tag or a range this doesn't read: ignore it rather than refusing the package
    const op = m[1] ?? '';
    const nums = [m[2], m[3], m[4]].map((x) => (x === undefined || /^[xX*]$/.test(x) ? null : Number(x)));
    const [a, b, c] = nums;
    if (a === null) return []; // '*': every version
    if (op === '^') {
      // npm's caret: 0.x pins the minor, 0.0.x pins the patch, everything else its major.
      set.push({ op: '>=', v: [a, b ?? 0, c ?? 0] });
      set.push({ op: '<', v: a > 0 ? [a + 1, 0, 0] : b === null ? [1, 0, 0] : b > 0 ? [0, b + 1, 0] : c === null ? [0, 1, 0] : [0, 0, c + 1] });
    } else if (op === '~' || op === '~>') {
      set.push({ op: '>=', v: [a, b ?? 0, c ?? 0] });
      set.push({ op: '<', v: [a, (b ?? 0) + 1, 0] });
    } else if (op === '>=' || op === '<=' || op === '>' || op === '<') {
      set.push({ op, v: [a, b ?? 0, c ?? 0] });
    } else if (b === null) {
      set.push({ op: '>=', v: [a, 0, 0] }); set.push({ op: '<', v: [a + 1, 0, 0] });
    } else if (c === null) {
      set.push({ op: '>=', v: [a, b, 0] }); set.push({ op: '<', v: [a, b + 1, 0] });
    } else {
      set.push({ op: '=', v: [a, b, c] });
    }
  }
  return set;
}

/** Does this version fit that range? Enough of semver for a dependency range (caret, tilde, x-ranges, comparators). */
export function satisfies(version, range) {
  const v = parseVersion(version);
  if (!v) return false;
  const wantPre = /-[0-9A-Za-z]/.test(String(range ?? ''));
  if (v[3] && !wantPre) return false; // a prerelease is only picked when the range asks for one
  for (const alt of String(range ?? '').split('||')) {
    if (comparatorsFor(alt).every(({ op, v: t }) => {
      const c = cmpVersion(v, [...t, '']);
      return op === '=' ? c === 0 : op === '>=' ? c >= 0 : op === '<=' ? c <= 0 : op === '>' ? c > 0 : c < 0;
    })) return true;
  }
  return false;
}

/** The version a registry document's range means: the newest published one that fits, else its `latest` tag. */
export function pickVersion(data, range) {
  const tags = data?.['dist-tags'] ?? {};
  const versions = Object.keys(data?.versions ?? {});
  const want = String(range ?? '').trim();
  if (want && data?.versions?.[want]) return want; // an exact version, pinned
  if (want && tags[want]) return tags[want]; // a dist-tag
  const fits = versions.filter((v) => satisfies(v, want || '*')).sort((a, b) => cmpVersion(parseVersion(a), parseVersion(b)));
  return fits.at(-1) ?? (want ? null : (tags.latest ?? null));
}

/**
 * Whether an optional platform package belongs on this computer — `@img/sharp-darwin-arm64` on a Mac, and not the
 * other twenty. npm drops the rest by these same fields; fetched by hand, they have to be checked.
 */
export function platformOk(info, { platform = process.platform, arch = process.arch, libc = process.report?.getReport?.().header?.glibcVersionRuntime ? 'glibc' : (platform === 'linux' ? 'musl' : undefined) } = {}) {
  const pick = (list) => (Array.isArray(list) ? list : list ? [list] : []);
  const os = pick(info?.os), cpu = pick(info?.cpu), libcs = pick(info?.libc);
  if (os.length && !os.includes(platform)) return false;
  if (cpu.length && !cpu.includes(arch)) return false;
  if (libcs.length && libc && !libcs.includes(libc)) return false;
  return true;
}

async function registryJson(url, { fetchImpl, timeout }) {
  const res = await fetchImpl(url, { headers: { Accept: 'application/vnd.npm.install-v1+json, application/json' }, signal: AbortSignal.timeout(timeout) });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return res.json();
}

/**
 * Everything kokoro-js needs, resolved through the registry: the package, then each dependency's own range, breadth
 * first (a version already picked wins, which is what one shared node_modules means). → { wanted: Map(name → {version,
 * url}), missing: [] }.
 */
export async function resolvePackages({ registry = REGISTRY, fetchImpl = fetch, timeout = 60_000, log = [] } = {}) {
  const wanted = new Map(), missing = [], seen = new Map();
  const root = splitSpec(PACKAGE);
  const queue = [{ name: root.name, range: root.range }];
  const optional = new Set();
  const data = (name) => {
    if (!seen.has(name)) seen.set(name, registryJson(`${registry.replace(/\/+$/, '')}/${encodeURIComponent(name).replace(/^%40/, '@')}`, { fetchImpl, timeout }));
    return seen.get(name);
  };
  return (async () => {
    while (queue.length) {
      const { name, range, optional: opt } = queue.shift();
      if (wanted.has(name) || SKIP_PACKAGES.includes(name)) continue;
      if (opt) optional.add(name);
      let d;
      try { d = await data(name); } catch (e) {
        // A missing optional package is normal (the other platforms' binaries): only a real one is worth saying.
        if (!opt) missing.push(`${name}: ${String(e?.message ?? e)}`);
        continue;
      }
      const version = pickVersion(d, range);
      const info = version ? d?.versions?.[version] : null;
      if (!info?.dist?.tarball) { if (!opt) missing.push(`${name}@${range}: no version`); continue; }
      if (opt && !platformOk(info)) continue;
      wanted.set(name, { version, url: info.dist.tarball, deps: { ...info.dependencies } });
      for (const [dep, depRange] of Object.entries(info.dependencies ?? {})) {
        // A platform binary's own dependencies are still plain ones (sharp needs @img/sharp-libvips-<platform>).
        queue.push({ name: dep, range: depRange });
      }
      // Optional dependencies are mostly one binary per platform (sharp's, onnxruntime's): ask for each and let
      // platformOk() decide when its own metadata arrives.
      for (const [dep, depRange] of Object.entries(info.optionalDependencies ?? {})) queue.push({ name: dep, range: depRange, optional: true });
    }
    log.push(`resolved ${wanted.size} packages${missing.length ? `, ${missing.length} unreachable` : ''}`);
    return { wanted, missing };
  })();
}

/** One package's tarball, as bytes. */
async function fetchTarball(url, { fetchImpl, timeout }) {
  const res = await fetchImpl(url, { signal: AbortSignal.timeout(timeout), headers: { Accept: 'application/octet-stream' } });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

/**
 * Unpacks one npm tarball into `dir/node_modules/<name>`. npm's tarballs put everything under `package/`, and all the
 * metadata this needs is in the header — no gzip flag, a plain tar stream — so a small reader is enough and there's
 * no dependency to install first.
 */
export function unpackInto(dir, name, tgz) {
  const tar = gunzip(tgz);
  const dest = path.join(dir, 'node_modules', ...name.split('/'));
  mkdirSync(dest, { recursive: true });
  let files = 0;
  for (let at = 0; at + 512 <= tar.length;) {
    const header = tar.subarray(at, at + 512);
    if (header.every((b) => b === 0)) break;
    const str = (o, n) => header.subarray(o, o + n).toString('utf8').replace(/\0.*$/, '').trim();
    const size = parseInt(str(124, 12), 8) || 0;
    const type = String.fromCharCode(header[156]) || '0';
    const rel = str(0, 100) || (str(345, 155) ? `${str(345, 155)}/${str(0, 100)}` : '');
    const body = tar.subarray(at + 512, at + 512 + size);
    at += 512 + Math.ceil(size / 512) * 512;
    // Everything in an npm tarball sits under package/; that's the package's own folder.
    const parts = rel.split('/').filter(Boolean);
    if (parts[0] !== 'package' || parts.length < 2) continue;
    const out = path.join(dest, ...parts.slice(1));
    // Never write outside the package's folder (a malicious tarball's ../).
    if (!out.startsWith(dest + path.sep)) continue;
    if (type === '5') { mkdirSync(out, { recursive: true }); continue; }
    if (type !== '0' && type !== '7') continue; // links and devices: npm's own files never need them
    mkdirSync(path.dirname(out), { recursive: true });
    writeFileSync(out, body);
    files++;
  }
  return files;
}

/**
 * Installs kokoro-js into `dir`. → { ok, reason, log }.
 *
 * npm when this computer has one and it works; otherwise the packages are fetched straight from the npm registry and
 * unpacked into `dir/node_modules` (installWithRegistry). That second way is the one a packaged Jarvis takes: the app
 * ships its own Node.js runtime, which has no npm beside it, so `npm install` there fails with ENOENT on every
 * machine — the "install did not finish" this used to show. `dir` is a writable folder in the user's Jarvis folder,
 * never the app bundle (see kokoroDir()).
 */
export async function install({ dir = installDir(), npm = process.platform === 'win32' ? 'npm.cmd' : 'npm', timeout = 20 * 60_000, env = process.env, registry = env.KOKORO_NPM_REGISTRY || REGISTRY, fetchImpl = fetch, useNpm = true } = {}) {
  if (useNpm) {
    const r = spawnSync(npm, ['install', PACKAGE, '--no-audit', '--no-fund', '--save-exact'], {
      cwd: dir, timeout, encoding: 'utf8', windowsHide: true, env: { ...env, npm_config_loglevel: 'error' },
    });
    const log = `${r.stdout ?? ''}\n${r.stderr ?? ''}`.trim().slice(-4000);
    // No npm to run (the app's own Node, or a Node installed without one): take the registry path instead of failing.
    if (r.error && r.error.code === 'ENOENT') return await withRegistry(dir, { registry, fetchImpl, log: 'there is no npm here' });
    if (r.error) return { ok: false, reason: registryProblem(r.error), log: String(r.error.message) };
    if (r.status !== 0) {
      // npm's own failure is often the CUDA download onnxruntime tries on Linux (a machine with no CUDA gets it
      // anyway); the registry path skips that entirely, and kokoro-js speaks on the CPU without it.
      const viaRegistry = await withRegistry(dir, { registry, fetchImpl, log: `npm install failed:\n${log}` });
      if (viaRegistry.ok) return viaRegistry;
      return { ok: false, reason: registryProblem(r.error) ?? 'install', log: `${log}\n\n${viaRegistry.log ?? ''}`.trim().slice(-4000) };
    }
    if (!moduleInstalled(dir)) return { ok: false, reason: 'install', log: `${log}\nnpm finished but kokoro-js isn't there`.trim() };
    return { ok: true, reason: 'installed', log };
  }
  return withRegistry(dir, { registry, fetchImpl });
}

/** Tries the registry way and folds its log into the one the caller shows. */
async function withRegistry(dir, { registry, fetchImpl, log }) {
  const r = await installWithRegistry({ dir, registry, fetchImpl });
  return { ...r, log: [log, r.log].filter(Boolean).join('\n').slice(-4000) };
}

/**
 * kokoro-js and everything it needs, fetched straight from the npm registry and unpacked into `dir/node_modules`:
 * what `npm install` does, without npm. Only the packages kokoro's speech path uses are fetched — `sharp` is left
 * out (kokoro-js brings it in for pictures, never for a voice) — and no install scripts run, so nothing reaches for
 * CUDA or GitHub: onnxruntime-node's CPU library travels in its own tarball.
 */
export async function installWithRegistry({ dir = installDir(), registry = REGISTRY, fetchImpl = fetch, timeout = 60_000 } = {}) {
  const log = [];
  try {
    const { wanted, missing } = await resolvePackages({ registry, fetchImpl, timeout, log });
    // Every reason this returns carries the line that explains it: a report from someone whose install stopped is
    // only useful if it says what stopped it.
    if (!wanted.size) return { ok: false, reason: 'network', log: [...log, ...missing, 'nothing could be read from the registry'].join('\n').slice(-4000) };
    let files = 0;
    const errors = [];
    for (const [name, info] of wanted) {
      try {
        const tgz = await fetchTarball(info.url, { fetchImpl, timeout });
        files += unpackInto(dir, name, tgz);
        log.push(`${name}@${info.version}`);
      } catch (e) { errors.push(`${name}: ${String(e?.message ?? e)}`); }
    }
    if (!moduleInstalled(dir)) {
      return { ok: false, reason: errors.length ? 'install' : 'network', log: [...log, ...errors, ...missing].join('\n').slice(-4000) };
    }
    return { ok: true, reason: 'installed', log: [...log, ...errors, ...missing].join('\n').slice(-4000), files };
  } catch (e) {
    return { ok: false, reason: 'network', log: [...log, String(e?.message ?? e)].join('\n').slice(-4000) };
  }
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
