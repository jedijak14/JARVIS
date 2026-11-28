// The sidecar's side of the local voices and the services added with a key: the real sidekick.mjs spawned with a
// temp HOME and data folder, driven over its NDJSON pipe. Kokoro and eSpeak NG are picked with no key at all (and
// either can be absent: the panel is told why), a service is added with its key and keeps its models, and a scan of
// this computer answers. No network, no real keys (the one server is a stub on a loopback port). Run: npm test
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SIDEKICK = fileURLToPath(new URL('../sidekick.mjs', import.meta.url));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function start(home) {
  const data = path.join(home, 'data');
  const env = { ...process.env, HOME: home, USERPROFILE: home, JARVIS_DATA_DIR: data };
  for (const k of Object.keys(env)) if (/_API_KEY$|^JARVIS_HANDS$|^JARVIS_AGENT$|^JARVIS_KOKORO/.test(k)) delete env[k];
  const child = spawn(process.execPath, [SIDEKICK], { env, stdio: ['pipe', 'pipe', 'pipe'] });
  const out = [], waiters = [];
  let buf = '', err = '';
  child.stderr.on('data', (d) => { err += d; });
  child.stdout.on('data', (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i); buf = buf.slice(i + 1);
      let m; try { m = JSON.parse(line); } catch { continue; }
      out.push(m);
      for (const w of [...waiters]) if (w.pred(m)) { waiters.splice(waiters.indexOf(w), 1); w.res(m); }
    }
  });
  const next = (pred, what, from = out.length, ms = 15000) => {
    const seen = out.slice(from).find(pred);
    if (seen) return Promise.resolve(seen);
    return new Promise((res, rej) => {
      const t = setTimeout(() => rej(new Error(`timed out waiting for ${what}\nstderr:\n${err.slice(-2000)}`)), ms);
      waiters.push({ pred, res: (m) => { clearTimeout(t); res(m); } });
    });
  };
  const send = (m) => child.stdin.write(`${JSON.stringify(m)}\n`);
  return {
    out, send,
    config: () => JSON.parse(fs.readFileSync(path.join(data, 'Jarvis', 'Data', 'settings.json'), 'utf8')),
    // The panel's state, as the sidecar sends it when the panel opens.
    async panel(from = out.length) { send({ type: 'panel_open' }); return (await next((m) => m.type === 'panel' && m.msg?.kind === 'state', 'panel state', from)).msg.state; },
    // State after a menu click: the next panel state, which is what the panel redraws from.
    async click(id) { const from = out.length; send({ type: 'menu', id }); return next((m) => m.type === 'panel' && m.msg?.kind === 'state', `state after ${id}`, from); },
    async stale(id, { note = true } = {}) { // a menu click whose answer is a note (something went wrong) and/or a state
      const from = out.length; send({ type: 'menu', id });
      return { note: note ? (await next((m) => m.type === 'panel' && m.msg?.kind === 'note', `a note after ${id}`, from, 20000)).msg : null,
        state: (await next((m) => m.type === 'panel' && m.msg?.kind === 'state', `state after ${id}`, from, 20000)).msg.state };
    },
    async panelNote(from, pred = () => true) { return (await next((m) => m.type === 'panel' && m.msg?.kind === 'note' && pred(m.msg), 'a note', from, 20000)).msg; },
    async stop() { child.stdin.end(); child.kill(); await new Promise((r) => (child.exitCode != null ? r() : child.once('exit', r))); },
    stderr: () => err,
  };
}
async function saved(s, pred, what) {
  for (let i = 0; i < 200; i++) { try { if (pred(s.config())) return s.config(); } catch {} await sleep(50); }
  assert.fail(`${what}: ${JSON.stringify((() => { try { return s.config(); } catch { return null; } })())}`);
}
const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-localvoice-')));
// Where the app keeps keys: gg-core's auth.json (in a test home, under .gg).
const authText = (home) => { try { return fs.readFileSync(path.join(home, '.gg', 'auth.json'), 'utf8'); } catch { return ''; } };
const homes = [];

// A stub OpenAI-compatible server: /v1/models answers with what it serves (a real key is never involved).
const stub = http.createServer((req, res) => {
  if (req.url.endsWith('/models')) {
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify({ data: [{ id: 'meta/llama-3.3-70b-instruct' }, { id: 'nvidia/nemotron-4-340b-instruct' }] }));
  }
  res.writeHead(404); res.end('{}');
});
await new Promise((r) => stub.listen(0, '127.0.0.1', r));
const port = stub.address().port;

try {
  {
    const home = tmp(); homes.push(home);
    const s = start(home);
    const st = await s.panel();
    // The Speaking page's two local voices are both offered, with no key asked for.
    assert.ok(st.kokoroVoices.length >= 28, `every Kokoro voice is listed (${st.kokoroVoices.length})`);
    assert.equal(st.kokoroVoice, 'af_heart', 'and the default one is picked');
    assert.equal(st.kokoroSpeed, 1);
    assert.equal(st.tts, 'fish', 'the voice starts as Fish Audio');
    assert.equal(typeof st.espeak?.ok, 'boolean', 'and the panel is told whether eSpeak NG is here');
    assert.ok(st.espeak.install, 'with the command that installs it');
    assert.equal(st.gatewayPresets.length >= 6, true, 'the Add form offers the known services');
    assert.deepEqual(st.gateways, [], 'and none is added yet');
    assert.equal(st.machine, null, 'nothing has been scanned yet');

    // Kokoro, picked with no key: saved, and the panel says whether it's here (it isn't in a bare test home).
    await s.click('tts:kokoro');
    await saved(s, (c) => c.tts === 'kokoro', 'tts is Kokoro');
    const k = (await s.panel()).kokoro;
    assert.equal(k.ready, false);
    assert.equal(k.installed, false);
    assert.equal(k.installSize, '250 MB');

    // eSpeak NG, picked with no key: how to install it is said (this sandbox has neither).
    const from = s.out.length;
    s.send({ type: 'menu', id: 'tts:espeak' });
    const said = await s.panelNote(from, (m) => /eSpeak/i.test(m.text));
    assert.equal(said.bad, true);
    assert.match(said.text, /install|apt|brew|pkg/i);
    await saved(s, (c) => c.tts === 'espeak', 'tts is eSpeak NG');

    // Its settings are saved, and only the values it offers are taken.
    await s.click('kokorovoice:am_puck');
    await s.click('kokorospeed:1.2');
    await s.click('espeakspeed:999'); // not one of its speeds: the default stands (165)
    await s.click('espeakspeed:210');
    await s.click('espeakpitch:65');
    const c = await saved(s, (x) => x.kokoroSpeed === 1.2 && x.espeakPitch === 65, 'the local voices are set');
    assert.equal(c.kokoroVoice, 'am_puck');
    assert.equal(c.espeakSpeed, 210);
    assert.equal(c.espeakPitch, 65);

    // A service with a key: its models are read from it and saved, its entry shows them, and its key is saved under
    // its own id (never another provider's).
    const addFrom = s.out.length;
    s.send({ type: 'panel_gateway_add', preset: 'openai-compatible', name: 'Stub NIM', baseUrl: `http://127.0.0.1:${port}/v1`, key: 'test-key-not-real' });
    const note = await s.panelNote(addFrom, (m) => /Stub NIM/.test(m.text));
    assert.equal(note.bad, false, note.text);
    assert.match(note.text, /2 models/);
    const gw = (await s.panel()).gateways;
    assert.equal(gw.length, 1);
    assert.equal(gw[0].provider, 'gw:stub-nim');
    assert.equal(gw[0].on, true, 'its key is saved');
    assert.deepEqual(gw[0].models.map((m) => m.id), ['meta/llama-3.3-70b-instruct', 'nvidia/nemotron-4-340b-instruct']);
    assert.ok(authText(home).includes('gw:stub-nim'), 'the key is stored under the gateway id');

    // Its models are the ones pickable: choosing one makes it the model in use (its key stays its own).
    const picked = await s.stale(`model:gw:stub-nim:meta/llama-3.3-70b-instruct`, { note: false });
    assert.equal(picked.state.model?.provider, 'gw:stub-nim', 'the picked model is the gateway\'s');
    assert.equal((await saved(s, (c) => c.provider === 'gw:stub-nim', 'the gateway model is picked')).model, 'meta/llama-3.3-70b-instruct');
    const row = (await s.panel()).gateways.find((g) => g.id === 'stub-nim');
    assert.equal(row.used, true, 'and the Accounts tab shows it in use');

    // Read again on demand.
    const readFrom = s.out.length;
    s.send({ type: 'panel_gateway_refresh', id: 'stub-nim' });
    assert.match((await s.panelNote(readFrom, (m) => /Stub NIM/.test(m.text))).text, /2 models/);

    // A scan of this computer answers with the panel's shape (nothing but a GPU and the CPU is found here).
    const scanFrom = s.out.length;
    s.send({ type: 'panel_machine_scan' });
    const scanNote = await s.panelNote(scanFrom, (m) => /Found:|No local servers/.test(m.text));
    assert.ok(/Found:|No local servers/.test(scanNote.text));
    const m = (await s.panel()).machine;
    assert.ok(m, 'the scan is in the state');
    assert.ok(Array.isArray(m.local) && Array.isArray(m.disk));
    assert.equal(typeof m.cpus, 'number');

    // Removing it takes its key too, and its entry leaves the page.
    const removed = await s.stale('gwremove:stub-nim.yes'); // the panel's armed Remove sends .yes once confirmed
    assert.match(removed.note.text, /removed/, `removal says so: ${removed.note.text}`);
    const gone = await s.panel();
    assert.deepEqual(gone.gateways, [], `the service is gone (${JSON.stringify(gone.gateways)})`);
    assert.equal(authText(home).includes('gw:stub-nim'), false, 'and so is its key');
    await s.stop();
  }

  // A service that can't be reached is refused in the user's words, and nothing is saved for it.
  {
    const home = tmp(); homes.push(home);
    const s = start(home);
    await s.panel();
    const from = s.out.length;
    s.send({ type: 'panel_gateway_add', preset: 'groq', name: 'Nowhere', baseUrl: 'http://127.0.0.1:1/v1', key: 'x' });
    const note = await s.panelNote(from, (m) => /Nowhere|couldn't reach/.test(m.text));
    assert.equal(note.bad, true);
    assert.match(note.text, /couldn't reach|type|model/i);
    assert.deepEqual((await s.panel()).gateways, [], 'nothing is saved for an unreachable service');
    await s.stop();
  }
} finally {
  stub.close();
  for (const h of homes) fs.rmSync(h, { recursive: true, force: true });
}
console.log('local voice sidecar tests: passed');
