import path from 'node:path';

const KEEP = 100;
const MAX_AGE = 60 * 60 * 24 * 30 * 1000;

/** Local at-most-once guard: a restart never silently repeats a task that may already have changed the desktop. */
export function createRelayJournal({ dataDir, read, write, now = Date.now }) {
  const file = path.join(dataDir, 'relay-tasks.json');
  let rows = read(file) ?? {};
  if (!rows || typeof rows !== 'object' || Array.isArray(rows)) rows = {};
  const prune = () => {
    const cutoff = now() - MAX_AGE;
    rows = Object.fromEntries(Object.entries(rows)
      .filter(([, value]) => value && value.at >= cutoff)
      .sort((a, b) => b[1].at - a[1].at).slice(0, KEEP));
  };
  return {
    get(id) { return rows[id] ?? null; },
    async started(id) {
      prune(); rows[id] = { state: 'running', at: now() }; await write(file, rows);
    },
    async finished(id, { status, result = '', error = '' }) {
      prune(); rows[id] = { state: status === 'failed' ? 'failed' : 'completed', at: now(), result: String(result).slice(0, 6000), error: String(error).slice(0, 500) };
      await write(file, rows);
    },
    file,
  };
}
