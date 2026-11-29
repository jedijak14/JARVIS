import assert from 'node:assert/strict';
import { createRelayJournal } from '../relay-journal.mjs';

let saved = null, now = 10_000;
const read = () => saved;
const write = async (_file, value) => { saved = structuredClone(value); };
const journal = createRelayJournal({ dataDir: '/tmp/jarvis-test', read, write, now: () => now });
await journal.started('a');
assert.equal(journal.get('a').state, 'running');
const afterRestart = createRelayJournal({ dataDir: '/tmp/jarvis-test', read, write, now: () => now });
assert.equal(afterRestart.get('a').state, 'running', 'an interrupted task is not silently run again');
await afterRestart.finished('a', { status: 'completed', result: 'Finished' });
assert.deepEqual(createRelayJournal({ dataDir: '/tmp/jarvis-test', read, write, now: () => now }).get('a'), { state: 'completed', at: 10_000, result: 'Finished', error: '' });
now += 31 * 24 * 60 * 60 * 1000;
await afterRestart.started('b');
assert.equal(afterRestart.get('a'), null, 'old receipts are pruned');
console.log('relay journal tests: passed');
