import { getArtifact } from '../lib/chat.js';
import { fail, json, method, requireSession, setupError } from '../lib/http.js';

export default async function handler(req, res) {
  if (!method(req, res, ['GET'])) return;
  try {
    const session = await requireSession(req, res);
    if (!session) return;
    const artifact = await getArtifact(session.ownerId, String(req.query?.id ?? ''));
    if (!artifact) return fail(res, 404, 'Artifact not found.');
    const { ownerId: _ownerId, ...publicArtifact } = artifact;
    return json(res, 200, { artifact: publicArtifact });
  } catch (err) { setupError(res, err); }
}
