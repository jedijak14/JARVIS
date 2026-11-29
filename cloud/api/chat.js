import { askCloud, getConversation, listConversations } from '../lib/chat.js';
import { fail, json, method, readBody, requireSession, setupError } from '../lib/http.js';
import { rateLimit } from '../lib/redis.js';

export default async function handler(req, res) {
  if (!method(req, res, ['GET', 'POST'])) return;
  try {
    const session = await requireSession(req, res);
    if (!session) return;
    if (req.method === 'GET') {
      const id = String(req.query?.id ?? '');
      if (id) {
        const conversation = await getConversation(session.ownerId, id);
        if (!conversation) return fail(res, 404, 'Conversation not found.');
        const { ownerId: _ownerId, ...publicConversation } = conversation;
        return json(res, 200, { conversation: publicConversation });
      }
      return json(res, 200, { conversations: await listConversations(session.ownerId) });
    }
    const body = readBody(req, 12_000);
    const message = typeof body.message === 'string' ? body.message.trim() : '';
    if (!message || message.length > 8000) return fail(res, 400, 'Write a message between 1 and 8,000 characters.');
    if (body.id != null && !/^[a-f0-9]{24,40}$/.test(String(body.id))) return fail(res, 400, 'That conversation id is invalid.');
    if (await rateLimit(`chat:${session.ownerId}`, 20, 60) > 20) return fail(res, 429, 'You have sent several messages in a short time. Try again in a minute.');
    const result = await askCloud(session.ownerId, { id: String(body.id ?? ''), message });
    return json(res, 200, result);
  } catch (err) { setupError(res, err); }
}
