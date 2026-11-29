// The local voices: eSpeak NG's WAV handling, Kokoro's setup scan, its install, and the engine that keeps the model
// in its own process. Nothing here downloads, spawns npm or loads a model. Run: npm test
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { ESPEAK_INSTALL, espeak, hasEspeak, normalize, parseWav, pcmFromFloat, resample, toWav, trim } from '../audio.mjs';
import { DEFAULT_VOICE, VOICES, cacheDir, install, installWithRegistry, modelCached, moduleInstalled, satisfies, pickVersion, platformOk, resolvePackages, scan, sizeLabel, unpackInto, voiceList } from '../kokoro.mjs';
import { gzipSync } from 'node:zlib';
import { createKokoroEngine } from '../kokoro-engine.mjs';
import { describe as describeScan, portOpen, scanComputer, gpuInfo } from '../setup.mjs';

const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'jarvis-local-voice-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- PCM ----------
{
  const pcm = pcmFromFloat(new Float32Array([0, 0.5, -0.5, 2, -2]), 1);
  assert.equal(pcm.length, 10);
  assert.deepEqual([0, 1, 2, 3, 4].map((i) => pcm.readInt16LE(i * 2)), [0, 16384, -16383, 32767, -32767], 'clipped, not wrapped');
  const loud = normalize(pcmFromFloat(new Float32Array(200).fill(0.1)));
  let peak = 0;
  for (let i = 0; i < loud.length; i += 2) peak = Math.max(peak, Math.abs(loud.readInt16LE(i)));
  assert.ok(peak > 0.5 * 32767 && peak <= 32767, 'a quiet reply is lifted to a normal loudness');
  const already = pcmFromFloat(new Float32Array(100).fill(0.9));
  assert.equal(normalize(already).equals(already), true, 'a loud one is left alone');

  const silence = Buffer.alloc(24_000 * 2);
  const one = resample(pcmFromFloat(new Float32Array(24_000).fill(0.25)), 24_000, 12_000);
  assert.equal(one.length, 12_000 * 2, 'half the rate, half the samples');
  const up = resample(one, 12_000, 48_000);
  assert.equal(up.length, 48_000 * 2, 'and back up');
  assert.equal(trim(Buffer.concat([silence.subarray(0, 8000), pcmFromFloat(new Float32Array(4000).fill(0.3)), silence]), 8000).length < 8000 + 8000 + 4000, true, 'the silence around a word is cut');

  const wav = toWav(pcm, 24_000);
  assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
  const back = parseWav(wav);
  assert.equal(back.rate, 24_000);
  assert.deepEqual([...back.pcm], [...pcm], 'a WAV made here reads back the same');
}

// ---------- eSpeak ----------
{
  // A stand-in for espeak writing a WAV on stdout, at 22050 Hz, in stereo.
  const samples = Buffer.alloc(2205 * 2 * 2);
  for (let i = 0; i < 2205; i++) { samples.writeInt16LE(1000, i * 4); samples.writeInt16LE(1000, i * 4 + 2); }
  const head = Buffer.alloc(44);
  head.write('RIFF', 0); head.writeUInt32LE(36 + samples.length, 4); head.write('WAVE', 8); head.write('fmt ', 12);
  head.writeUInt32LE(16, 16); head.writeUInt16LE(1, 20); head.writeUInt16LE(2, 22); head.writeUInt32LE(22050, 24);
  head.writeUInt32LE(22050 * 4, 28); head.writeUInt16LE(4, 32); head.writeUInt16LE(16, 34); head.write('data', 36);
  head.writeUInt32LE(samples.length, 40);
  const wav = Buffer.concat([head, samples]);
  const calls = [];
  const out = await espeak('Hello there.', { rate: 24_000, exec: async (cmd, args) => { calls.push([cmd, args]); return { code: 0, stdout: wav, stderr: '' }; } });
  assert.equal(out.ok, true);
  assert.equal(out.rate, 24_000);
  assert.equal(out.pcm.length, Math.round(2205 * (24_000 / 22050)) * 2, 'resampled to the overlay\'s rate, downmixed to mono');
  assert.equal(calls[0][0], 'espeak-ng', 'espeak-ng first');
  assert.ok(calls[0][1].includes('--stdout')); assert.ok(calls[0][1].includes('Hello there.'));

  const missing = await espeak('Hi.', { exec: async () => ({ code: -1, stdout: '', stderr: '' }) });
  assert.deepEqual(missing, { ok: false, reason: 'missing' }, 'no eSpeak: said plainly, so the panel can point at the install line');
  assert.match(ESPEAK_INSTALL.linux, /apt/);
  const failed = await espeak('Hi.', { exec: async () => ({ code: 3, stdout: '', stderr: 'bad voice' }) });
  assert.equal(failed.reason, 'error', 'a real espeak error is reported as one');
  assert.deepEqual((await espeak('Hi.', { exec: async () => ({ code: -1, stdout: '' }) })).reason, 'missing', 'a program that fails to start (code -1) is a missing one');
  assert.equal((await hasEspeak(async () => ({ code: -1 }))).ok, false);
  assert.equal((await hasEspeak(async (cmd) => ({ code: cmd === 'espeak-ng' ? 0 : -1, stdout: 'eSpeak NG 1.52' }))).version, 'eSpeak NG 1.52');
}

// ---------- Kokoro: the voices, and the cache ----------
{
  assert.equal(DEFAULT_VOICE, 'af_heart');
  assert.ok(VOICES.length >= 28 && VOICES.every((v) => /^[a-z]{2}_[a-z]+$/.test(v.id) && v.note && v.name), 'every voice is one Kokoro serves, with a line about it');
  assert.deepEqual(voiceList('en-US').map((v) => v.id).slice(0, 2), ['af_heart', 'af_bella']);
  assert.equal(voiceList('en-GB').every((v) => v.lang === 'en-GB'), true);
  assert.equal(voiceList('zh').length, 2);
  assert.equal(sizeLabel(184_000_000), '184 MB');

  const dir = path.join(tmp, 'cache');
  // Compared as paths, not strings: path.join gives backslashes on Windows.
  const REPO = 'models--onnx-community--Kokoro-82M-v1.0-ONNX';
  assert.equal(cacheDir({ XDG_CACHE_HOME: '/x' }), path.join('/x', 'huggingface', 'hub', REPO));
  assert.equal(cacheDir({ HF_HOME: '/h/.cache/huggingface' }), path.join('/h/.cache/huggingface', REPO), 'HF_HOME is the cache root itself');
  assert.equal(cacheDir({ HUGGINGFACE_HUB_CACHE: '/c/hub' }), path.join('/c/hub', REPO));
  assert.equal(modelCached(dir).ok, false, 'nothing downloaded yet');
  // A snapshot folder with a big weights file is a downloaded model.
  const snap = path.join(dir, 'snapshots', 'abc', 'onnx');
  fs.mkdirSync(snap, { recursive: true });
  fs.writeFileSync(path.join(snap, 'model_quantized.onnx'), Buffer.alloc(21_000_000));
  fs.writeFileSync(path.join(dir, 'snapshots', 'abc', 'config.json'), '{}');
  const cached = modelCached(dir);
  assert.equal(cached.ok, true); assert.equal(cached.bytes, 21_000_002);
}

// ---------- Kokoro: the scan ----------
{
  const empty = path.join(tmp, 'nothing');
  fs.mkdirSync(empty, { recursive: true });
  const s = await scan({ dir: empty, cache: path.join(tmp, 'cache-less'), exec: async () => ({ code: 1 }), env: {} });
  assert.deepEqual([s.ready, s.installed, s.cached, s.installable], [false, false, false, true]);
  assert.equal(s.engine, null);

  // Installed + downloaded → ready on kokoro-js.
  const inst = path.join(tmp, 'installed');
  for (const p of ['node_modules/kokoro-js', 'node_modules/@huggingface/transformers']) {
    fs.mkdirSync(path.join(inst, p), { recursive: true }); fs.writeFileSync(path.join(inst, p, 'package.json'), '{}');
  }
  assert.equal(moduleInstalled(inst), true);
  assert.equal(moduleInstalled(empty), false);
  const both = await scan({ dir: inst, cache: path.join(tmp, 'cache'), exec: async () => ({ code: 1 }), env: {} });
  assert.deepEqual([both.ready, both.engine, both.installed, both.cached], [true, 'kokoro-js', true, true]);

  // Python's kokoro-onnx with its files is a Kokoro this computer already has.
  const py = await scan({ dir: empty, cache: path.join(tmp, 'cache-less'), exec: async (cmd, args) => (String(args?.[1]).includes('kokoro_onnx') ? { code: 0, stdout: '0.4.4\n' } : { code: 1 }), env: { JARVIS_PYTHON: 'python3' } });
  assert.equal(py.python.ok, true);
  assert.equal(py.engine, null, 'without its model files it still has nothing to say');

  // Install with no npm at all (what the app ships): it goes through the registry instead, and with the registry
  // unreachable the reason is the network, not a missing npm — that was the bug this covers.
  const bad = await install({ dir: path.join(tmp, 'no-npm'), npm: path.join(tmp, 'definitely-not-npm'), timeout: 5000, fetchImpl: async () => { throw new Error('no network here'); } });
  assert.equal(bad.ok, false); assert.equal(bad.reason, 'network');
  assert.match(bad.log, /no network here/);
}

// ---------- Kokoro: the install without npm (the registry way a packaged app takes) ----------
{
  // Version ranges, which is what decides whether a dependency's newest release is allowed: a caret on 0.x pins the
  // minor (npm's rule), which is the difference between sharp 0.34 (what transformers asks for) and 0.35 next door.
  const cases = [['0.34.5', '^0.34.1', true], ['0.35.6', '^0.34.1', false], ['3.8.1', '^3.5.1', true],
    ['1.21.0', '1.21.0', true], ['2.0.0', '^1.2.1', false], ['1.2.3', '~1.2', true], ['1.3.0', '~1.2', false],
    ['0.0.3', '^0.0.3', true], ['0.0.4', '^0.0.3', false], ['1.5.0', '>=1.0.0 <2.0.0', true], ['2.0.0', '>=1.0.0 <2.0.0', false],
    ['1.0.0-beta.2', '^1.0.0', false], ['1.2.9', '*', true], ['1.4.0', '1.x', true], ['2.0.0', '1.x', false]];
  for (const [v, r, want] of cases) assert.equal(satisfies(v, r), want, `${v} in ${r}`);
  // If one ever stops passing on its own, the line says which: CI (Windows and macOS too) prints this in a failure.
  console.log('semver cases:', cases.length);
  assert.equal(pickVersion({ 'dist-tags': { latest: '0.35.6' }, versions: { '0.34.1': {}, '0.34.5': {}, '0.35.6': {} } }, '^0.34.1'), '0.34.5');
  assert.equal(pickVersion({ 'dist-tags': { latest: '1.0.0', next: '2.0.0-rc.1' }, versions: { '1.0.0': {}, '2.0.0-rc.1': {} } }, 'next'), '2.0.0-rc.1');
  assert.equal(pickVersion({ 'dist-tags': { latest: '1.0.0' }, versions: { '1.0.0': {} } }, '^9.0.0'), null, 'nothing that fits says so, rather than guessing');

  // Platform binaries: the one for this computer in, the other twenty out (npm does this by os/cpu; fetched by hand
  // it has to be done here — that's what would otherwise put darwin-arm64 on a Windows machine).
  const here = { platform: 'win32', arch: 'x64', libc: undefined };
  assert.equal(platformOk({ os: ['win32'], cpu: ['x64'] }, here), true);
  assert.equal(platformOk({ os: ['darwin'], cpu: ['arm64'] }, here), false);
  assert.equal(platformOk({ os: ['linux'], cpu: ['x64'], libc: ['glibc'] }, { platform: 'linux', arch: 'x64', libc: 'musl' }), false);
  assert.equal(platformOk({ os: ['linux'], cpu: ['x64'], libc: ['musl'] }, { platform: 'linux', arch: 'x64', libc: 'musl' }), true);
  assert.equal(platformOk({}, here), true, 'a package with no platform says it runs anywhere');

  // A fake registry: the same documents npmjs.org serves, and tarballs built here, so this runs offline.
  const tarball = (files) => {
    const blocks = files.map(([name, body]) => {
      const b = Buffer.from(body);
      const h = Buffer.alloc(512);
      h.write(name, 0);
      h.write('000644 \0', 100);
      h.write(b.length.toString(8).padStart(11, '0') + ' ', 124);
      h.write('0', 156);
      h.write('ustar\0', 257);
      const sum = [...h].reduce((a, x) => a + x, 0);
      h.write(sum.toString(8).padStart(6, '0') + '\0 ', 148);
      return Buffer.concat([h, b, Buffer.alloc((512 - (b.length % 512)) % 512)]);
    });
    return gzipSync(Buffer.concat([...blocks, Buffer.alloc(1024)]));
  };
  const docs = {
    'kokoro-js': { 'dist-tags': { latest: '1.2.1' }, versions: { '1.2.1': { dependencies: { '@huggingface/transformers': '^3.5.1' }, optionalDependencies: { 'not-for-us': '^1.0.0' }, dist: { tarball: 'https://reg/kokoro-js.tgz' } } } },
    '@huggingface/transformers': { 'dist-tags': { latest: '3.5.2' }, versions: { '3.5.2': { dependencies: { sharp: '^0.34.1' }, dist: { tarball: 'https://reg/tf.tgz' } } } },
    sharp: { 'dist-tags': { latest: '0.34.5' }, versions: { '0.34.5': { optionalDependencies: { '@img/sharp-win32-x64': '^0.34.5', '@img/sharp-darwin-arm64': '^0.34.5' }, dist: { tarball: 'https://reg/sharp.tgz' } } } },
    'not-for-us': { 'dist-tags': { latest: '1.0.0' }, versions: { '1.0.0': { os: ['aix'], dist: { tarball: 'https://reg/no.tgz' } } } },
    '@img/sharp-win32-x64': { 'dist-tags': { latest: '0.34.5' }, versions: { '0.34.5': { os: ['win32'], cpu: ['x64'], dist: { tarball: 'https://reg/win.tgz' } } } },
    '@img/sharp-darwin-arm64': { 'dist-tags': { latest: '0.34.5' }, versions: { '0.34.5': { os: ['darwin'], cpu: ['arm64'], dist: { tarball: 'https://reg/mac.tgz' } } } },
  };
  const asked = [];
  const fetchImpl = async (url) => {
    asked.push(url);
    const name = decodeURIComponent(url.split('/').pop().replace(/\.tgz$/, ''));
    if (url.endsWith('.tgz')) {
      const files = name === 'kokoro-js'
        ? [['package/package.json', JSON.stringify({ name, version: '1.2.1' })], ['package/dist/kokoro.js', 'export const x = 1;']]
        : name === '@huggingface/transformers'
          ? [['package/package.json', JSON.stringify({ name, version: '3.5.2' })]]
          : [['package/package.json', JSON.stringify({ name, version: '0.34.5' })], ['package/../../../escape.txt', 'nope']];
      return { ok: true, arrayBuffer: async () => tarball(files) };
    }
    const doc = docs[name];
    return { ok: !!doc, status: doc ? 200 : 404, json: async () => doc };
  };
  const resolved = await resolvePackages({ registry: 'https://reg', fetchImpl });
  const names = [...resolved.wanted.keys()].sort();
  // Only the platform package for the computer running the test — the other one is dropped, not missed.
  const thisPlatform = process.platform === 'win32' ? '@img/sharp-win32-x64' : process.platform === 'darwin' && process.arch === 'arm64' ? '@img/sharp-darwin-arm64' : null;
  assert.deepEqual(names, ['@huggingface/transformers', 'kokoro-js', 'sharp', ...(thisPlatform ? [thisPlatform] : [])].sort(), 'platform ones narrow to this computer; a missing one is not an error');
  assert.ok(!names.includes('not-for-us'), 'an optional package for another OS is dropped');

  // Unpacking: files under package/ land in node_modules/<name>/, and a tarball can't write outside its folder.
  const dir = path.join(tmp, 'registry-install');
  console.log('resolved offline:', names.join(','));
  unpackInto(dir, 'kokoro-js', tarball([['package/package.json', '{"name":"kokoro-js"}'], ['package/dist/kokoro.js', 'export const x = 1;']]));
  assert.equal(fs.readFileSync(path.join(dir, 'node_modules', 'kokoro-js', 'dist', 'kokoro.js'), 'utf8'), 'export const x = 1;');
  unpackInto(dir, 'kokoro-js', tarball([['package/../../escape.txt', 'nope']]));
  assert.equal(fs.existsSync(path.join(tmp, 'escape.txt')), false, 'a ../ in a tarball writes nothing outside the package');

  // The whole way: no npm (it isn't there), the registry answers, and it ends installed — the packaged app's path.
  const tgzFor = {
    'kokoro-js': [['package/package.json', '{"name":"kokoro-js","version":"1.2.1"}'], ['package/dist/kokoro.js', '']],
    '@huggingface/transformers': [['package/package.json', '{"name":"@huggingface/transformers","version":"3.5.2"}']],
    sharp: [['package/package.json', '{"name":"sharp","version":"0.34.5"}']],
  };
  const docFor = (name) => {
    const v = name === 'kokoro-js' ? '1.2.1' : name === '@huggingface/transformers' ? '3.5.2' : '0.34.5';
    const info = { dist: { tarball: `https://reg/${encodeURIComponent(name)}.tgz` } };
    if (name === 'kokoro-js') info.dependencies = { '@huggingface/transformers': '^3.5.1' };
    if (name === '@huggingface/transformers') info.dependencies = { sharp: '^0.34.1' };
    return { 'dist-tags': { latest: v }, versions: { [v]: info } };
  };
  const fetchKokoro = async (url) => {
    const last = decodeURIComponent(url.split('/').pop());
    if (last.endsWith('.tgz')) {
      const name = last.replace(/\.tgz$/, '');
      assert.ok(tgzFor[name], `unexpected tarball ${name}`);
      return { ok: true, arrayBuffer: async () => tarball(tgzFor[name]) };
    }
    return { ok: true, status: 200, json: async () => docFor(last) };
  };
  const inst = path.join(tmp, 'app-install');
  const r = await install({ dir: inst, npm: path.join(tmp, 'definitely-not-npm'), registry: 'https://reg', fetchImpl: fetchKokoro, timeout: 5000 });
  assert.equal(r.ok, true, r.log);
  assert.equal(moduleInstalled(inst), true);
  assert.match(r.log, /there is no npm here/, 'the log says the npm way was skipped, so a report explains itself');
}

// ---------- Kokoro: the engine, with the worker faked ----------
class FakeWorker extends EventEmitter {
  constructor(script) { super(); this.script = script; this.sent = []; FakeWorker.last = this; }
  send(m) { this.sent.push(m); this.script(m, this).catch(() => {}); }
  kill() { this.dead = true; this.emit('exit', 0, 'SIGTERM'); }
  unref() {}
}
const pcmSlice = () => Buffer.alloc(2400 * 2, 0).fill(Buffer.from([0x10, 0x27])); // 0.25 s at 24 kHz

{
  const stopped = new Set();
  const script = async (m, w) => {
    if (m.t === 'load') { await sleep(2); w.emit('message', { t: 'load-progress', file: 'onnx/model_quantized.onnx', pct: 50 }); w.emit('message', { t: 'ready', voices: ['af_heart', 'am_michael'], device: 'cpu' }); }
    if (m.t === 'stop') stopped.add(m.id);
    if (m.t === 'say') {
      await sleep(1); // the worker's own pace: a stop can land first, as it can with a real one
      if (stopped.has(m.id)) return;
      w.emit('message', { t: 'begin', id: m.id });
      w.emit('message', { t: 'audio', id: m.id, pcm: pcmSlice().toString('base64'), rate: 24_000 });
      w.emit('message', { t: 'audio', id: m.id, pcm: pcmSlice().toString('base64'), rate: 24_000 });
      w.emit('message', { t: 'done', id: m.id });
    }
  };
  const Fork = (file) => new FakeWorker(script);
  const progress = [];
  const logs = [];
  const engine = createKokoroEngine({ dir: '/x', model: 'onnx-community/Kokoro-82M-v1.0-ONNX', rate: 24_000, Fork, file: '/fake/worker.mjs', log: (k, d) => logs.push([k, d]) });
  const loaded = await engine.load((p) => progress.push(p));
  assert.equal(loaded.ok, true);
  assert.deepEqual(progress, [{ file: 'onnx/model_quantized.onnx', pct: 50 }]);
  assert.equal(engine.loaded, true);
  assert.deepEqual(engine.voices, ['af_heart', 'am_michael']);

  const heard = [], ends = [];
  const v = engine.voiceFor({ voice: 'am_michael', speed: 1.1, onAudio: (pcm, rate) => heard.push([pcm, rate]), onEnd: () => ends.push('end') });
  v.open();
  v.say('Hello.'); v.say('  '); v.say('Again.');
  v.end();
  await sleep(30);
  assert.equal(heard.length, 4, 'two sentences, two slices each');
  assert.ok(heard.every(([pcm, rate]) => pcm.length > 0 && rate === 24_000));
  assert.deepEqual(ends, ['end'], 'end() waits for the last sentence');
  const says = FakeWorker.last.sent.filter((m) => m.t === 'say');
  assert.deepEqual(says.map((m) => m.text), ['Hello.', 'Again.'], 'an empty sentence isn\'t spoken');
  assert.deepEqual([says[0].voice, says[0].speed], ['am_michael', 1.1]);

  // abort: the sentence is stopped and nothing more is played.
  const heard2 = [];
  const v2 = engine.voiceFor({ onAudio: (pcm) => heard2.push(pcm), onEnd: () => assert.fail('an aborted voice never ends') });
  v2.open(); v2.say('Stop me.'); v2.abort();
  await sleep(10);
  assert.equal(heard2.length, 0);
  assert.ok(FakeWorker.last.sent.some((m) => m.t === 'stop'));

  // A crash fails the sentence in flight, and the next load starts a new worker.
  const v3 = engine.voiceFor({ onAudio: () => {}, onError: (e) => logs.push(['failed', e.message]) });
  let failedWith = null;
  v3.onError = (e) => { failedWith = e; };
  const w3 = FakeWorker.last;
  v3.open(); v3.say('Boom.');
  w3.emit('exit', 1, null);
  assert.match(String(failedWith?.message), /stopped/);
  assert.ok(logs.some(([k]) => k === 'kokoro_exit'));
  engine.close();
}

// A worker that never loads is a failure after the timeout, not a hang.
{
  const Fork = () => new FakeWorker(async () => {});
  const engine = createKokoroEngine({ dir: '/x', model: 'm', Fork, file: '/f', loadTimeout: 30, log: () => {} });
  const r = await engine.load();
  assert.equal(r.ok, false);
  assert.match(r.message, /too long/);
  engine.close();
}

// ---------- the setup scan ----------
{
  const probe = async (port) => port === 11_434 || port === 8000;
  const findings = await scanComputer({
    probe, env: { HOME: tmp, OLLAMA_MODELS: path.join(tmp, 'ollama-models') }, platform: 'linux', arch: 'x64',
    exec: async (cmd, args) => (String(args?.join(' ')).includes('--version') && cmd === 'espeak-ng' ? { code: 0, stdout: 'eSpeak NG 1.52\n' } : { code: 1, stdout: '' }),
    dir: path.join(tmp, 'nothing'), cache: path.join(tmp, 'cache-less'),
  });
  assert.deepEqual(findings.local.map((s) => s.id), ['ollama', 'vllm'], 'only the ports that are open');
  assert.equal(findings.speech.espeak.ok, true);
  assert.equal(findings.kokoro.ready, false);
  const lines = describeScan(findings);
  assert.ok(lines.some((l) => /Ollama/.test(l) && /vLLM/.test(l)));
  assert.ok(lines.some((l) => /eSpeak NG: installed/.test(l)));
  assert.ok(lines.some((l) => /Kokoro: not set up yet/.test(l)));

  // Models on disk are counted where the programs keep them.
  const blobs = path.join(tmp, 'ollama-models', 'blobs');
  fs.mkdirSync(blobs, { recursive: true });
  fs.writeFileSync(path.join(blobs, 'sha256-abc'), Buffer.alloc(1000));
  fs.writeFileSync(path.join(blobs, 'sha256-def.gguf'), Buffer.alloc(2000));
  const withDisk = await scanComputer({ probe: async () => false, env: { HOME: tmp, OLLAMA_MODELS: path.join(tmp, 'ollama-models') }, exec: async () => ({ code: 1 }), dir: path.join(tmp, 'nothing'), cache: path.join(tmp, 'cache-less') });
  const ollama = withDisk.disk.find((d) => d.id === 'ollama');
  assert.equal(ollama.count, 1, 'the .gguf blob only');
  assert.equal(ollama.size, 3000, 'the two blobs it has (1000 + 2000 bytes)');

  assert.equal((await portOpen(9, '127.0.0.1', 200)), false, 'a closed port answers at once');
  assert.equal(gpuInfo({ platform: 'darwin', arch: 'arm64' }).label.includes('Apple silicon'), true);
  assert.equal(gpuInfo({ platform: 'linux', arch: 'x64', exec: () => ({ code: 1 }) }).id, 'cpu');
  assert.deepEqual(gpuInfo({ platform: 'linux', arch: 'x64', exec: () => ({ code: 0, stdout: 'NVIDIA GeForce RTX 4090, 24564 MiB' }) }), { id: 'cuda', label: 'NVIDIA GeForce RTX 4090, 24564 MiB', cuda: true });
}

await fsp.rm(tmp, { recursive: true, force: true });
console.log('local voice tests: passed');
