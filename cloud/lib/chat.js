import { randomBytes } from 'node:crypto';
import { getJson, key, redis, setJson } from './redis.js';

const MODEL = () => process.env.JARVIS_CLOUD_MODEL || 'meta/llama-3.3-70b-instruct';
const NIM_URL = 'https://integrate.api.nvidia.com/v1/chat/completions';
const TTL = 60 * 60 * 24 * 30;
const MESSAGE_LIMIT = 24;

function artifactsFrom(text) {
  const out = [];
  const re = /```(html|mermaid)\s*\n([\s\S]*?)```/gi;
  let match;
  while ((match = re.exec(text)) && out.length < 3) {
    const source = match[2].trim();
    if (!source || source.length > 24_000) continue;
    const type = match[1].toLowerCase();
    out.push({ type, title: type === 'html' ? 'HTML artifact' : 'Mermaid diagram', source });
  }
  return out;
}

export async function listConversations(ownerId) {
  const ids = await redis('LRANGE', key('owner-conversations', ownerId), 0, 19);
  if (!Array.isArray(ids)) return [];
  const rows = await Promise.all(ids.map((id) => getJson(key('conversation', id))));
  return rows.filter((row) => row?.ownerId === ownerId).map(({ id, title, updatedAt, turns }) => ({
    id, title, updatedAt, messageCount: turns.length,
  }));
}

export async function getConversation(ownerId, id) {
  if (typeof id !== 'string' || !/^[a-f0-9]{24,40}$/.test(id)) return null;
  const conversation = await getJson(key('conversation', id));
  if (conversation?.ownerId !== ownerId) return null;
  return conversation;
}

export async function askCloud(ownerId, { id, message }) {
  const apiKey = process.env.NVIDIA_NIM_API_KEY || process.env.JARVIS_CLOUD_API_KEY;
  if (!apiKey) throw Object.assign(new Error('Cloud chat is not configured yet. Add NVIDIA_NIM_API_KEY in the Vercel project settings.'), { status: 503 });
  if (!id) id = randomBytes(16).toString('hex');
  let conversation = await getJson(key('conversation', id));
  if (conversation && conversation.ownerId !== ownerId) {
    throw Object.assign(new Error('Conversation not found.'), { status: 404 });
  }
  if (!conversation) conversation = { id, ownerId, title: message.slice(0, 80), turns: [], createdAt: Date.now(), updatedAt: Date.now() };
  const history = conversation.turns.slice(-MESSAGE_LIMIT).map(({ role, content }) => ({ role, content }));
  const payload = {
    model: MODEL(),
    messages: [
      { role: 'system', content: 'You are Jarvis Relay, a helpful assistant. You can chat and create self-contained diagrams or HTML artifacts in fenced ```mermaid and ```html blocks. You cannot access or control the paired desktop. A task queued for the desktop runs only after its owner opens and unlocks Jarvis there; the computer will apply its existing local confirmations and safety rules.' },
      ...history,
      { role: 'user', content: message },
    ],
    temperature: 0.7,
    max_tokens: 4096,
  };
  let response;
  try {
    response = await fetch(NIM_URL, {
      method: 'POST',
      headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(55_000),
    });
  } catch {
    throw Object.assign(new Error('The cloud model could not be reached. Try again in a moment.'), { status: 502 });
  }
  let data;
  try { data = await response.json(); } catch { data = null; }
  if (!response.ok) throw Object.assign(new Error(response.status === 429 ? 'The cloud model is busy or at its limit. Try again shortly.' : 'The cloud model did not accept this request. Check its key and model in Vercel settings.'), { status: response.status === 429 ? 429 : 502 });
  const answer = data?.choices?.[0]?.message?.content;
  if (typeof answer !== 'string' || !answer.trim()) throw Object.assign(new Error('The cloud model returned an empty reply.'), { status: 502 });
  const artifacts = artifactsFrom(answer).map((item) => ({ id: randomBytes(12).toString('hex'), type: item.type, title: item.title, source: item.source }));
  await Promise.all(artifacts.map((artifact) => setJson(key('artifact', artifact.id), { ...artifact, ownerId, conversationId: id, createdAt: Date.now() }, TTL)));
  conversation.turns.push({ role: 'user', content: message, createdAt: Date.now() }, { role: 'assistant', content: answer, artifacts: artifacts.map(({ id: artifactId, type, title }) => ({ id: artifactId, type, title })), createdAt: Date.now() });
  conversation.turns = conversation.turns.slice(-40);
  conversation.updatedAt = Date.now();
  await setJson(key('conversation', id), conversation, TTL);
  await redis('LPUSH', key('owner-conversations', ownerId), id);
  await redis('LTRIM', key('owner-conversations', ownerId), 0, 19);
  await redis('EXPIRE', key('owner-conversations', ownerId), TTL);
  return { conversation: { id, title: conversation.title, updatedAt: conversation.updatedAt, turns: conversation.turns }, artifacts: artifacts.map(({ source, ...artifact }) => artifact) };
}

export async function getArtifact(ownerId, id) {
  if (typeof id !== 'string' || !/^[a-f0-9]{24}$/.test(id)) return null;
  const artifact = await getJson(key('artifact', id));
  return artifact?.ownerId === ownerId ? artifact : null;
}
