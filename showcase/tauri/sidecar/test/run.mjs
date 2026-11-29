// Runs the sidecar's tests (npm test): every test/*.test.mjs, each in its own process, the original ones first in
// their old order and any newer file after them by name, stopping at the first failure. A new test file is picked up
// without touching package.json, so changes that each add one don't collide there.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = path.dirname(fileURLToPath(import.meta.url));
const FIRST = [
  'reply.test.mjs',
  'store.test.mjs',
  'repeat.test.mjs',
  'brain.test.mjs',
  'pointing.test.mjs',
  'safety.test.mjs',
  'voicemodel.test.mjs',
  'agentstream.test.mjs',
  'claudecode.test.mjs',
  'providers.test.mjs',
  'toolschema.test.mjs',
  'hands.test.mjs',
  'toolplay.test.mjs',
  'marks.test.mjs',
  'draw.test.mjs',
  'markdown.test.mjs',
  'caret.test.mjs',
  'tagplace.test.mjs',
  'intro.test.mjs',
  'speech.test.mjs',
  'fish.test.mjs',
  'gemini.test.mjs',
  'voicestudio.test.mjs',
  'wintray.test.mjs',
  'speaker.test.mjs',
  'localvoice.test.mjs',
  'localvoice-sidecar.test.mjs',
  'gateways.test.mjs',
  'secrets.test.mjs',
  'looks.test.mjs',
  'activity.test.mjs',
  'prompt.test.mjs',
  'platform.test.mjs',
  'hitrects.test.mjs',
  'askbar.test.mjs',
  'diagnostics.test.mjs',
  'errors.test.mjs',
  'local.test.mjs',
  'about.test.mjs',
  'agents.test.mjs',
  'agentrun.test.mjs',
  'agenthome.test.mjs',
  'whatsnew.test.mjs',
];
const all = readdirSync(dir).filter((f) => f.endsWith('.test.mjs'));
const order = [...FIRST.filter((f) => all.includes(f)), ...all.filter((f) => !FIRST.includes(f)).sort()];
for (const f of order) {
  // Which file is running, so a failure (on a CI runner whose log is all there is) names it at once.
  process.stdout.write(`\n▸ ${f}\n`);
  // Each file gets its own home folder, so no test ever reads or migrates the real ~/.gg or ~/Jarvis.
  const data = mkdtempSync(path.join(os.tmpdir(), 'jarvis-test-'));
  const r = spawnSync(process.execPath, [path.join(dir, f)], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, HOME: data, USERPROFILE: data }, encoding: 'utf8' });
  rmSync(data, { recursive: true, force: true });
  process.stdout.write(r.stdout ?? '');
  process.stderr.write(r.stderr ?? '');
  if (r.status !== 0) {
    console.error(`\n${f} failed`);
    // On GitHub Actions the log is a zip behind the API; an annotation is the one thing readable from elsewhere.
    // The failure's own last lines go in it, escaped so a newline or a % doesn't break it.
    if (process.env.GITHUB_ACTIONS === 'true') {
      process.stdout.write(r.stdout ?? '');
      const tail = `${r.stdout ?? ''}\n${r.stderr ?? ''}`.trim().split('\n').slice(-16).join('\n')
        .replace(/%/g, '%25').replace(/\r/g, '').replace(/\n/g, '%0A');
      console.error(`::error title=${f} failed::${tail.slice(0, 3000)}`);
    }
    process.exit(r.status ?? 1);
  }
}
