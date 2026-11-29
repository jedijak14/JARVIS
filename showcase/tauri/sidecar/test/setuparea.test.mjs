// The setup area after the first run: the panel's Get set up page is fed by the real sidekick.mjs, spawned with a
// temp HOME and data dir. It covers what the user asked for — setup reachable again at startup rather than found by
// right-clicking the panel — and that its offer is quiet enough to live with: it comes back each launch while a
// brain or a voice is missing, goes away when told "not now", and for good when told "never". No network, no keys.
// Run: npm test
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SIDEKICK = fileURLToPath(new URL('../sidekick.mjs', import.meta.url));

function start(home) {
  const data = path.join(home, 'data');
  const env = { ...process.env, HOME: home, USERPROFILE: home, JARVIS_DATA_DIR: data, JARVIS_VERSION: '0.0.0-test' };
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
  const next = (pred, what, from = out.length, ms = 20000) => {
    const seen = out.slice(from).find(pred);
    if (seen) return Promise.resolve(seen);
    return new Promise((res, rej) => {
      const t = setTimeout(() => rej(new Error(`timed out waiting for ${what}\nstderr:\n${err.slice(-2000)}`)), ms);
      waiters.push({ pred, res: (m) => { clearTimeout(t); res(m); } });
    });
  };
  const send = (m) => child.stdin.write(`${JSON.stringify(m)}\n`);
  return {
    send,
    // Anything the sidecar says (the guide opening is one of these lines).
    wait: (pred, what, ms = 20000) => next(pred, what, 0, ms),
    config: () => JSON.parse(fs.readFileSync(path.join(data, 'Jarvis', 'Data', 'settings.json'), 'utf8')),
    // Writes settings before launch, for a home that already went through setup.
    async stop() { child.stdin.end(); child.kill(); await new Promise((r) => (child.exitCode != null ? r() : child.once('exit', r))); },
    // The panel's state, which is what the Get set up page draws: press panel_open and wait for the next state.
    async panel() { const from = out.length; send({ type: 'panel_open' }); return (await next((m) => m.type === 'panel' && m.msg?.kind === 'state', 'panel state', from)).msg.state; },
    async act(id) { const from = out.length; send({ type: 'menu', id }); return from; },
  };
}
const settle = (ms = 300) => new Promise((r) => setTimeout(r, ms));
const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-setuparea-')));
const homes = [];

try {
  // A home that went through setup long ago: the guide is not reopened by itself, but the page is there to go back to.
  {
    const home = tmp(); homes.push(home);
    const settings = path.join(home, 'data', 'Jarvis', 'Data', 'settings.json');
    fs.mkdirSync(path.dirname(settings), { recursive: true });
    fs.writeFileSync(settings, JSON.stringify({ name: 'Jarvis', onboarded: true, onboardStep: 0, setupVersion: 2 }));
    const s = start(home);
    const st = await s.panel();
    assert.ok(st.setup, 'the panel is told about the setup area');
    assert.equal(st.setup.onboarded, true);
    assert.equal(st.setup.version, 2, 'the guide version is what decides "once more"');
    assert.equal(typeof st.setup.done, 'object', 'the page gets a checklist');
    for (const k of ['model', 'voice', 'kokoro', 'keys']) assert.equal(typeof st.setup.done[k], 'boolean', `the checklist says whether ${k} is done`);
    assert.equal(st.setup.done.model, false, 'nothing picked in this home yet');
    assert.equal(st.setup.unfinished, true, 'a brain and a voice are still missing');

    console.log('setup state:', JSON.stringify({ onboarded: st.setup.onboarded, unfinished: st.setup.unfinished, dir: st.kokoro.dir }));
    // Kokoro's folder is the user's own data folder, never the app bundle (which is read-only in a packaged app).
    assert.match(st.kokoro.dir, /Jarvis[\\/]Data[\\/]kokoro$/, `the install goes in the data folder: ${st.kokoro.dir}`);
    assert.equal(st.kokoro.error, null);
    // The speaking page's rows still get the same Kokoro state the setup page uses.
    assert.equal(st.kokoro.installed, false);
    await s.stop();
  }

  // A brand new home: the guide opens by itself, as it always did on a first run (the one thing that must not change).
  {
    const home = tmp(); homes.push(home);
    const s = start(home);
    await s.wait((m) => m.type === 'onboarding', 'the guide to open on a first run');
    const st = await s.panel();
    assert.equal(st.setup.onboarded, false, 'a first run says so');
    assert.equal(st.setup.offer, false, 'no offer on Home while the guide itself is opening');
    await s.stop();
  }

  // "Not now" and "Never ask again": each writes its own setting, and the offer stops for this launch / for good.
  {
    const home = tmp(); homes.push(home);
    const settings = path.join(home, 'data', 'Jarvis', 'Data', 'settings.json');
    fs.mkdirSync(path.dirname(settings), { recursive: true });
    fs.writeFileSync(settings, JSON.stringify({ name: 'Jarvis', onboarded: true, onboardStep: 0, setupVersion: 2 }));
    const s = start(home);
    await s.panel();
    await s.act('setup_later');
    for (let i = 0; i < 100; i++) { try { if (s.config().setupOfferDismissed === 2) break; } catch {} await settle(50); }
    assert.equal(s.config().setupOfferDismissed, 2, '"not now" is remembered as this guide version');
    assert.equal(s.config().setupOfferOff, false, 'and does not turn off later offers');
    await s.act('setup_never');
    for (let i = 0; i < 100; i++) { try { if (s.config().setupOfferOff === true) break; } catch {} await settle(50); }
    assert.equal(s.config().setupOfferOff, true, '"never ask again" is remembered for good');
    const st = await s.panel();
    assert.equal(st.setup.offer, false, 'and the offer is gone from Home');
    await s.stop();
  }
} finally {
  for (const h of homes) await fs.promises.rm(h, { recursive: true, force: true });
}

console.log('setup area tests: passed');
