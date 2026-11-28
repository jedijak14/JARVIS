// API keys for anything else: the gateway list, its catalog reader, and the provider it registers so a request
// reaches the right address with the right key. Run: npm test
import assert from 'node:assert/strict';
import http from 'node:http';
import { AuthStorage } from '@kenkaiiii/gg-core';
import { providerRegistry } from '@kenkaiiii/gg-ai';
import { MAX_GATEWAYS, PRESETS, PRESET, gatewayId, gatewayFor, keyLink, newGateway, providerId, savedGateways } from '../gateways.mjs';
import { contextOf, entrySeesImages, isChatModel, parseCatalog, readCatalog } from '../catalog.mjs';
import { gatewayKey, registerGateway, removeGatewayKey, saveGatewayKey, catalogProblem, gatewayProblem } from '../gateway.mjs';
import { checkLink, SAFE } from '../safety.mjs';

// ---------- the list of services ----------
{
  assert.ok(PRESETS.length >= 9, 'a preset for each of the big OpenAI-compatible services');
  for (const p of PRESETS) {
    assert.match(p.id, /^[a-z0-9-]+$/);
    assert.ok(p.name && p.why, `${p.id} says what it is and why`);
    assert.equal(new URL(p.baseUrl || 'https://x/').protocol, 'https:', `${p.id} is https (the custom one is filled in)`);
    if (p.link) { assert.equal(checkLink(p.link).level, SAFE, `${p.id}'s key page passes open_link`); assert.equal(keyLink(p), p.link); }
  }
  assert.equal(PRESET('nvidia').baseUrl, 'https://integrate.api.nvidia.com/v1', 'NVIDIA NIM, where the key works');
  assert.ok(PRESET('groq') && PRESET('mistral'), 'Groq and Mistral too');
  assert.equal(keyLink(PRESET('nvidia')), 'https://build.nvidia.com/');
}

// ---------- adding one ----------
{
  assert.equal(gatewayId('My Server!'), 'my-server');
  assert.equal(gatewayId('nvidia', ['nvidia']), 'nvidia-2', 'a second account on one service gets its own id');
  const a = newGateway([], { preset: 'nvidia' });
  assert.equal(a.error, undefined);
  assert.equal(a.gateway.id, 'nvidia'); assert.equal(a.gateway.baseUrl, 'https://integrate.api.nvidia.com/v1');
  assert.equal(a.gateway.images, null, 'models the catalog doesn\'t describe get no picture until the user says so');
  assert.deepEqual(a.gateway.models, []);
  assert.equal(providerId(a.gateway), 'gw:nvidia');

  assert.match(newGateway([a.gateway], { preset: 'nvidia' }).error, /already uses that address/, 'added twice by mistake: said so');
  const b = newGateway([a.gateway], { preset: 'nvidia', name: 'NVIDIA (work)' });
  assert.equal(b.error, undefined, 'a second account is a different key on the same address, which is allowed');
  assert.equal(b.gateway.id, 'nvidia-2', 'the same service twice: two accounts, two keys');

  assert.match(newGateway([], { preset: 'nvidia', name: 'x', baseUrl: 'ftp://x' }).error, /http/);
  assert.match(newGateway([], { preset: 'nope' }).error, /Pick a service/);
  const custom = newGateway([], { preset: 'openai-compatible', name: 'Work vLLM', baseUrl: 'http://10.0.0.5:8000', images: true });
  assert.equal(custom.gateway.baseUrl, 'http://10.0.0.5:8000/v1', 'a bare host gets /v1');
  assert.equal(custom.gateway.images, true, 'the user\'s answer stands for every model there');
  assert.equal(custom.gateway.id, 'work-vllm');
  assert.equal(custom.gateway.context, 32768, 'the preset\'s context when none is given');
  assert.equal(newGateway([], { preset: 'openai-compatible', name: 'x', baseUrl: 'http://h:1', context: 200000 }).gateway.context, 200000);
  const many = Array.from({ length: MAX_GATEWAYS }, (_, i) => ({ id: `s${i}`, name: `S${i}`, baseUrl: `https://s${i}.example/v1` }));
  assert.match(newGateway(many, { preset: 'groq' }).error, /up to 16/);

  const saved = [a.gateway, { id: 'bad id!', name: 'x', baseUrl: 'https://x/v1' }, null];
  assert.deepEqual(savedGateways(saved).map((g) => g.id), ['nvidia'], 'only well-formed entries are used');
  assert.equal(gatewayFor([a.gateway], 'gw:nvidia'), a.gateway);
  assert.equal(gatewayFor([a.gateway], 'gw:other'), null);
  assert.equal(gatewayFor([a.gateway], 'openai'), null);
}

// ---------- what a service's catalog says ----------
{
  // NVIDIA's shape: max_context_length, supports_vision; and a lot of rows that aren't chat.
  const nvidia = { data: [
    { id: 'meta/llama-3.3-70b-instruct', max_context_length: 131072 },
    { id: 'nvidia/nemotron-nano-12b-v2-vl', max_context_length: 131072, supports_vision: true },
    { id: 'nvidia/nv-embedqa-e5-v5', max_context_length: 512 },
    { id: 'nvidia/riva-tts', max_context_length: 1000 },
  ] };
  const parsed = parseCatalog({ id: 'nvidia' }, nvidia, 131072);
  assert.deepEqual(parsed.models.map((m) => m.id), ['meta/llama-3.3-70b-instruct', 'nvidia/nemotron-nano-12b-v2-vl'], 'embeddings and speech are left out');
  assert.equal(parsed.all, 4); assert.equal(parsed.skipped, 2);
  assert.equal(parsed.models[1].images, true, 'supports_vision: true');
  assert.equal(parsed.models[0].images, false, 'a text model reads no pictures');
  assert.equal(parsed.rows[0].contextWindow, 131072);
  assert.equal(parsed.rows[0].provider, 'gw:nvidia');
  assert.deepEqual(parsed.rows[0].authStorageKeys, ['gw:nvidia'], 'the key is looked up under the gateway\'s own name');

  // Groq/OpenRouter's shape: context_window. Mistral's: no context at all (the preset's stands in).
  assert.equal(contextOf({ context_window: 200000 }), 200000);
  assert.equal(contextOf({ max_input_tokens: 32000 }), 32000);
  assert.equal(contextOf({}), 0);
  const groq = parseCatalog({ id: 'groq', context: 90000 }, { data: [{ id: 'llama-3.3-70b-versatile', context_window: 131072 }, { id: 'llama-3.2-11b-vision-preview' }, { id: 'whisper-large-v3' }] }, 90000);
  assert.deepEqual(groq.models.map((m) => m.id), ['llama-3.2-11b-vision-preview', 'llama-3.3-70b-versatile'], 'sorted by name, whisper left out');
  assert.equal(groq.models.find((m) => /vision/.test(m.id)).images, true, 'a name with vision in it says so');
  assert.equal(parseCatalog({ id: 'm' }, { data: [{ id: 'mistral-large-latest' }] }, 65536).rows[0].contextWindow, 65536);

  // Shapes other than {data: []}: a bare list, {models: []}, a row with architecture.modalities.
  assert.equal(parseCatalog({ id: 'x' }, [{ id: 'a' }], 32768).models.length, 1);
  assert.equal(parseCatalog({ id: 'x' }, { models: [{ id: 'b' }] }, 32768).models.length, 1);
  assert.equal(entrySeesImages({ id: 'q', architecture: { input_modalities: ['text', 'image'] } }), true);
  assert.equal(entrySeesImages({ id: 'q', modalities: ['text'] }), false);
  assert.equal(isChatModel({ id: 'text-embedding-3-large' }), false);
  assert.equal(isChatModel({ id: 'gpt-4o-mini', type: 'embedding' }), false, 'a catalog that says outright');
  assert.equal(isChatModel({ id: 'mythomax-l2-13b' }), true);
  // A reasoning name is a hint only: the row still works either way.
  assert.equal(parseCatalog({ id: 'x' }, { data: [{ id: 'deepseek-r1-distill' }] }, 32768).rows[0].supportsThinking, true);
}

// ---------- reading a live (stand-in) catalog ----------
const requests = [];
const server = http.createServer((req, res) => {
  requests.push({ url: req.url, auth: req.headers.authorization });
  const key = String(req.headers.authorization ?? '').replace(/^Bearer /, '');
  if (req.url === '/good/v1/models' && key === 'nvapi-good') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ data: [{ id: 'meta/llama-3.3-70b-instruct', max_context_length: 131072 }] }));
  }
  if (req.url === '/good/v1/models') { res.writeHead(401, { 'Content-Type': 'application/json' }); return res.end('{"error":"bad key"}'); }
  if (req.url === '/flush/v1/models') { res.writeHead(431); return res.end(); }
  if (req.url === '/nolist/v1/models') { res.writeHead(404); return res.end('{}'); }
  if (req.url === '/good/v1/chat/completions') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.write('data: {"id":"1","object":"chat.completion.chunk","model":"m","choices":[{"index":0,"delta":{"role":"assistant","content":"Hi."},"finish_reason":null}]}\n\n');
    res.write('data: {"id":"1","object":"chat.completion.chunk","model":"m","choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":3,"completion_tokens":1,"total_tokens":4}}\n\n');
    res.write('data: [DONE]\n\n');
    return res.end();
  }
  res.writeHead(404); res.end('{}');
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;

{
  const g = { id: 'nvidia', name: 'NVIDIA NIM', baseUrl: `${base}/good/v1`, context: 131072 };
  const r = await readCatalog(g, 'nvapi-good');
  assert.equal(r.ok, true);
  assert.deepEqual(r.models.map((m) => m.id), ['meta/llama-3.3-70b-instruct']);
  assert.equal(requests.at(-1).auth, 'Bearer nvapi-good', 'the key goes in the request, and nowhere else');

  const bad = await readCatalog(g, 'nope');
  assert.deepEqual([bad.ok, bad.reason], [false, 'key'], 'a 401 is the key, said plainly');

  const noList = await readCatalog({ ...g, baseUrl: `${base}/nolist/v1` }, 'k');
  assert.equal(noList.reason, 'models', 'a 404 means: type the model\'s name');
  assert.match(catalogProblem(g, 'models'), /doesn't publish a model list/);
  assert.match(catalogProblem(g, 'key'), /isn't right/);
  assert.match(gatewayProblem({ name: 'NVIDIA NIM' }, new Error('HTTP 401: Unauthorized')), /rejected the key/);
  assert.equal(gatewayProblem({ name: 'X' }, new Error('socket hang up')), '');
}

// ---------- the provider it registers ----------
{
  const g = { id: 'mine', name: 'My server', baseUrl: `${base}/good/v1`, thinking: false };
  assert.equal(registerGateway(g), true, 'registered from gg-ai\'s own OpenAI transport');
  assert.ok(providerRegistry.has('gw:mine'));
  const entry = providerRegistry.get('gw:mine');
  let seen = null;
  // The transport is called with the gateway's address, the key, and none of OpenAI's own extras.
  const events = [];
  const stream = entry.stream({ provider: 'gw:mine', model: 'meta/llama-3.3-70b-instruct', apiKey: 'nvapi-good', accountId: 'should-be-dropped',
    thinking: 'high', messages: [{ role: 'user', content: 'hi' }], maxTokens: 32 });
  for await (const ev of stream) events.push(ev);
  seen = requests.filter((r) => r.url === '/good/v1/chat/completions').at(-1);
  assert.ok(seen, 'the request went to the gateway\'s own /chat/completions');
  assert.equal(seen.auth, 'Bearer nvapi-good');
  assert.ok(events.some((e) => e.type === 'done'), 'and the answer streamed back');
}

// ---------- keys, kept in auth.json under gw:<id> ----------
{
  const fs = await import('node:fs/promises');
  const os = await import('node:os');
  const path = await import('node:path');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'jarvis-gw-'));
  const auth = new AuthStorage(path.join(dir, 'auth.json'));
  const g = { id: 'groq2', name: 'Groq (work)', baseUrl: 'https://api.groq.com/openai/v1' };
  assert.equal(await gatewayKey(auth, g), null);
  await saveGatewayKey(auth, g, '  gsk_123  ');
  assert.equal(await gatewayKey(auth, g), 'gsk_123', 'trimmed, and found again');
  assert.equal(await auth.hasProviderAuth('gw:groq2'), true);
  await saveGatewayKey(auth, g, 'gsk_456');
  assert.equal(await gatewayKey(auth, g), 'gsk_456', 'a new key replaces the old one');
  await removeGatewayKey(auth, g);
  assert.equal(await gatewayKey(auth, g), null, 'removed');
  assert.equal(await auth.hasProviderAuth('gw:groq2'), false);
  await assert.rejects(saveGatewayKey(auth, g, '   '), /empty key/);
  await fs.rm(dir, { recursive: true, force: true });
}

server.close();
console.log('gateway tests: passed');
