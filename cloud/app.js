const $ = (id) => document.getElementById(id);
const ui = {
  welcome: $('welcome'), app: $('app'), statusDot: $('status-dot'), statusLabel: $('status-label'),
  pairDialog: $('pair-dialog'), taskDialog: $('task-dialog'), artifactDialog: $('artifact-dialog'),
  conversations: $('conversation-list'), tasks: $('task-list'), devices: $('device-list'), messages: $('messages'), chatTitle: $('chat-title'),
  chatForm: $('chat-form'), message: $('message'), send: $('send'), pairForm: $('pair-form'), pairCode: $('pair-code'), pairError: $('pair-error'),
  taskForm: $('task-form'), taskPrompt: $('task-prompt'), taskError: $('task-error'),
};
let currentId = '', busy = false, timers = [], artifactSource = '';
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (x) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[x]));
async function api(path, options = {}) {
  const response = await fetch(`/api/${path}`, { credentials: 'same-origin', cache: 'no-store', ...options, headers: { ...(options.body ? { 'content-type': 'application/json' } : {}), ...(options.headers ?? {}) } });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) { if (response.status === 401 || response.status === 403 && data.error?.startsWith('Pair a Jarvis desktop')) showWelcome(); throw new Error(data.error || 'Request failed.'); }
  return data;
}
function setStatus(text, ok = false) { ui.statusLabel.textContent = text; ui.statusDot.classList.toggle('ok', ok); }
function showWelcome() { clearInterval(timers.pop()); timers = []; currentId = ''; ui.welcome.hidden = false; ui.app.hidden = true; $('lock-button').hidden = false; ui.chatTitle.textContent = 'New conversation'; renderMessages([]); ui.conversations.replaceChildren(); ui.tasks.replaceChildren(); ui.devices.replaceChildren(); setStatus('Not paired'); }
function showApp() { ui.welcome.hidden = true; ui.app.hidden = false; $('lock-button').hidden = false; setStatus('Paired browser', true); }
function renderMessages(turns = []) {
  ui.messages.replaceChildren();
  if (!turns.length) {
    ui.messages.innerHTML = '<div class="empty-state"><div class="mini-orb"></div><h2>What’s on your mind?</h2><p>Ask a question, request a Mermaid diagram, or ask for a self-contained HTML artifact. This cloud chat does not control your desktop.</p></div>';
    return;
  }
  for (const turn of turns) {
    const row = document.createElement('article'); row.className = `message ${turn.role === 'user' ? 'user' : 'assistant'}`;
    const avatar = document.createElement('div'); avatar.className = 'avatar'; avatar.textContent = turn.role === 'user' ? 'YOU' : 'J';
    const bubble = document.createElement('div'); bubble.className = 'bubble';
    if (turn.role === 'user') bubble.textContent = turn.content;
    else {
      // Only allow basic formatting. Model text is not treated as HTML.
      const chunks = String(turn.content).split(/```(html|mermaid|[a-z0-9_-]*)\s*\n([\s\S]*?)```/gi);
      if (chunks.length === 1) bubble.textContent = turn.content;
      else {
        for (let i = 0; i < chunks.length;) {
          const text = chunks[i++]; if (text) { const p = document.createElement('p'); p.textContent = text; bubble.append(p); }
          if (i >= chunks.length) break;
          const lang = chunks[i++], source = chunks[i++] ?? '';
          if (['html', 'mermaid'].includes(lang.toLowerCase())) continue;
          const pre = document.createElement('pre'); pre.textContent = source; bubble.append(pre);
        }
      }
      for (const artifact of turn.artifacts ?? []) {
        const card = document.createElement('div'); card.className = 'inline-artifact';
        const label = document.createElement('span'); label.textContent = `${artifact.type === 'html' ? 'HTML' : 'DIAGRAM'} · ${artifact.title}`;
        const button = document.createElement('button'); button.type = 'button'; button.textContent = 'Open artifact'; button.onclick = () => openArtifact(artifact.id);
        card.append(label, button); bubble.append(card);
      }
    }
    row.append(avatar, bubble); ui.messages.append(row);
  }
  ui.messages.scrollTop = ui.messages.scrollHeight;
}
async function refreshConversations() {
  const { conversations = [] } = await api('chat'); ui.conversations.replaceChildren();
  for (const row of conversations) {
    const button = document.createElement('button'); button.className = `conv${row.id === currentId ? ' active' : ''}`; button.type = 'button'; button.textContent = row.title || 'Conversation'; button.title = row.title || '';
    button.onclick = () => openConversation(row.id); ui.conversations.append(button);
  }
}
async function openConversation(id) {
  currentId = id;
  const { conversation } = await api(`chat?id=${encodeURIComponent(id)}`);
  ui.chatTitle.textContent = conversation.title || 'Conversation'; renderMessages(conversation.turns || []); await refreshConversations();
}
function renderTasks(tasks = []) {
  ui.tasks.replaceChildren();
  for (const task of tasks.slice(0, 6)) {
    const row = document.createElement('div'); row.className = 'task-mini';
    const state = document.createElement('strong'); state.className = 'task-status'; state.textContent = task.status;
    const text = document.createElement('span'); text.textContent = task.prompt || task.result || task.error || 'Desktop task';
    row.append(state, text); ui.tasks.append(row);
  }
}
async function refreshTasks() { const { tasks = [] } = await api('tasks'); renderTasks(tasks); }
function renderDevices(devices = []) {
  ui.devices.replaceChildren();
  for (const device of devices) {
    const row = document.createElement('div'); row.className = 'device-row';
    const label = document.createElement('span'); label.textContent = device.name || 'Jarvis desktop'; label.title = label.textContent;
    const remove = document.createElement('button'); remove.type = 'button'; remove.textContent = 'Remove'; remove.title = `Remove ${label.textContent}`;
    remove.onclick = async () => {
      if (!confirm(`Unpair ${label.textContent}? Queued cloud tasks will be canceled; a task already running on the desktop may finish.`)) return;
      try { await api('devices', { method: 'POST', body: JSON.stringify({ deviceId: device.id }) }); await refreshDevices(); await refreshTasks(); }
      catch (error) { setStatus(error.message); }
    };
    row.append(label, remove); ui.devices.append(row);
  }
}
async function refreshDevices() { const { devices = [] } = await api('devices'); renderDevices(devices); }
function startPolling() {
  clearInterval(timers.pop());
  timers.push(setInterval(async () => {
    try { await refreshConversations(); await refreshTasks(); await refreshDevices(); } catch { /* a later poll will retry */ }
  }, 12_000));
}
function mermaidSvg(source) {
  const direction = source.match(/^\s*(?:flowchart|graph)\s+(LR|RL|TD|TB|BT)\b/im)?.[1]?.toUpperCase() || 'LR';
  const horizontal = ['LR', 'RL'].includes(direction), nodes = new Map(), edges = [];
  const maxNodes = 80, maxEdges = 120;
  const add = (raw) => {
    const match = /^\s*([A-Za-z_][\w-]*)(?:\s*\[([^\]]*)\]|\s*\(([^)]*)\)|\s*\{([^}]*)\}|\s*"([^"]*)")?\s*$/.exec(raw.replace(/\|[^|]*\|/g, '').replace(/--\s*[^-]+$/, '').trim());
    if (!match) return null;
    const id = match[1], label = match.slice(2).find((x) => x != null) ?? id;
    if (!nodes.has(id)) {
      if (nodes.size >= maxNodes) return null;
      nodes.set(id, { id, label: label.slice(0, 64) });
    } else if (label !== id) nodes.get(id).label = label.slice(0, 64);
    return id;
  };
  for (const line of String(source).split(/\r?\n/)) {
    if (edges.length >= maxEdges || nodes.size >= maxNodes) break;
    const parts = line.split(/(?:-->|==>|-\.->|---)/).map((x) => x.trim()).filter(Boolean);
    if (parts.length < 2) continue;
    for (let i = 0; i < parts.length - 1 && edges.length < maxEdges; i++) {
      const from = add(parts[i]), to = add(parts[i + 1]);
      if (from && to) edges.push([from, to]);
      if (nodes.size >= maxNodes) break;
    }
  }
  const list = [...nodes.values()], width = horizontal ? Math.max(360, list.length * 170 + 40) : 330, height = horizontal ? 210 : Math.max(190, list.length * 100 + 30);
  const positions = new Map(list.map((node, i) => [node.id, horizontal ? { x: 20 + i * 170, y: 72 } : { x: 100, y: 20 + i * 100 }]));
  const escXml = (text) => String(text).replace(/[&<>"']/g, (x) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[x]));
  const arrows = edges.map(([from, to]) => {
    const a = positions.get(from), b = positions.get(to); if (!a || !b) return '';
    const x1 = a.x + (horizontal ? 130 : 65), y1 = a.y + (horizontal ? 27 : 54), x2 = b.x + (horizontal ? 0 : 65), y2 = b.y + (horizontal ? 27 : 0);
    return `<path d="M${x1} ${y1} L${x2} ${y2}" fill="none" stroke="#397b75" stroke-width="2" marker-end="url(#arrow)"/>`;
  }).join('');
  const boxes = list.map((node) => { const p = positions.get(node.id); return `<g><rect x="${p.x}" y="${p.y}" width="130" height="54" rx="9" fill="#eaf7f5" stroke="#6ab6aa"/><text x="${p.x + 65}" y="${p.y + 32}" text-anchor="middle" fill="#17332f" font-family="system-ui,sans-serif" font-size="13">${escXml(node.label)}</text></g>`; }).join('');
  const content = list.length ? `${arrows}${boxes}` : `<text x="20" y="40" fill="#50606c" font-family="system-ui,sans-serif" font-size="14">No previewable flowchart edges found. Use View source.</text>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Mermaid flowchart preview" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}"><defs><marker id="arrow" markerWidth="8" markerHeight="8" refX="6" refY="3" orient="auto"><path d="M0,0 L0,6 L7,3 z" fill="#397b75"/></marker></defs>${content}</svg>`;
}
function safeHtmlPreview(source) {
  const doc = new DOMParser().parseFromString(String(source), 'text/html');
  for (const link of doc.querySelectorAll('a, area')) {
    link.removeAttribute('href'); link.removeAttribute('xlink:href'); link.removeAttribute('target');
  }
  doc.querySelectorAll('form, base, link').forEach((node) => node.remove());
  for (const meta of doc.querySelectorAll('meta[http-equiv]')) if (meta.httpEquiv.toLowerCase() === 'refresh') meta.remove();
  const policy = doc.createElement('meta');
  policy.httpEquiv = 'Content-Security-Policy';
  policy.content = "default-src 'none'; img-src data: blob:; style-src 'unsafe-inline'; script-src 'none'; connect-src 'none'; form-action 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; navigate-to 'none'";
  doc.head.prepend(policy);
  return `<!doctype html>${doc.documentElement.outerHTML}`;
}
async function openArtifact(id) {
  const { artifact } = await api(`artifact?id=${encodeURIComponent(id)}`); artifactSource = artifact.source;
  $('artifact-type').textContent = artifact.type === 'html' ? 'HTML ARTIFACT' : 'MERMAID DIAGRAM';
  $('artifact-title').textContent = artifact.title;
  $('artifact-code').textContent = artifact.source;
  $('artifact-code').hidden = true;
  $('artifact-code-toggle').textContent = 'View source';
  $('artifact-code-toggle').disabled = false;
  $('artifact-preview').hidden = false;
  const policy = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data: blob:; style-src 'unsafe-inline'; script-src 'none'; connect-src 'none'; form-action 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; navigate-to 'none'">`;
  if (artifact.type === 'html') {
    $('artifact-preview').srcdoc = safeHtmlPreview(artifact.source);
  } else {
    $('artifact-preview').srcdoc = `<!doctype html><html><head>${policy}<style>html,body{margin:0;min-height:100%;font:14px system-ui,sans-serif}body{padding:28px;background:#f4f7f7;overflow:auto}svg{max-width:none}</style></head><body>${mermaidSvg(artifact.source)}</body></html>`;
  }
  ui.artifactDialog.showModal();
}
$('artifact-code-toggle').addEventListener('click', () => { $('artifact-code').hidden = !$('artifact-code').hidden; $('artifact-code-toggle').textContent = $('artifact-code').hidden ? 'View source' : 'Hide source'; });
$('artifact-download').addEventListener('click', () => {
  const html = $('artifact-type').textContent === 'HTML ARTIFACT';
  const blob = new Blob([artifactSource], { type: html ? 'text/html;charset=utf-8' : 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob); const a = document.createElement('a'); a.href = url; a.download = html ? 'jarvis-artifact.html' : 'jarvis-diagram.mmd'; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
});
$('pair-open').onclick = () => { ui.pairError.textContent = ''; ui.pairDialog.showModal(); ui.pairCode.focus(); };
$('pair-another').onclick = () => { ui.pairError.textContent = ''; ui.pairDialog.showModal(); ui.pairCode.focus(); };
$('pair-form').addEventListener('submit', async (event) => {
  event.preventDefault(); ui.pairError.textContent = 'Connecting…';
  try { await api('pair/claim', { method: 'POST', body: JSON.stringify({ code: ui.pairCode.value }) }); ui.pairDialog.close(); ui.pairCode.value = ''; await enterWorkspace(); }
  catch (error) { ui.pairError.textContent = error.message; }
});
$('new-chat').onclick = () => { currentId = ''; ui.chatTitle.textContent = 'New conversation'; renderMessages(); refreshConversations().catch(() => {}); ui.message.focus(); };
$('chat-form').addEventListener('submit', async (event) => {
  event.preventDefault(); const message = ui.message.value.trim(); if (!message || busy) return;
  busy = true; ui.send.disabled = true; ui.message.value = '';
  const turns = [...ui.messages.querySelectorAll('.message')];
  const row = document.createElement('article'); row.className = 'message user'; row.innerHTML = '<div class="avatar">YOU</div><div class="bubble"></div>'; row.querySelector('.bubble').textContent = message; ui.messages.append(row);
  const waiting = document.createElement('article'); waiting.className = 'message assistant'; waiting.innerHTML = '<div class="avatar">J</div><div class="bubble thinking">Thinking…</div>'; ui.messages.append(waiting); ui.messages.scrollTop = ui.messages.scrollHeight;
  try {
    const data = await api('chat', { method: 'POST', body: JSON.stringify({ id: currentId || undefined, message }) });
    currentId = data.conversation.id; ui.chatTitle.textContent = data.conversation.title || 'Conversation'; renderMessages(data.conversation.turns); await refreshConversations();
  } catch (error) { waiting.querySelector('.bubble').textContent = error.message; }
  finally { busy = false; ui.send.disabled = false; ui.message.focus(); }
});
ui.message.addEventListener('keydown', (event) => { if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); ui.chatForm.requestSubmit(); } });
$('queue-open').onclick = () => { ui.taskError.textContent = ''; ui.taskDialog.showModal(); ui.taskPrompt.focus(); };
$('task-form').addEventListener('submit', async (event) => {
  event.preventDefault(); ui.taskError.textContent = 'Queueing…';
  try { const prompt = ui.taskPrompt.value.trim(); await api('tasks', { method: 'POST', body: JSON.stringify({ prompt }) }); ui.taskDialog.close(); ui.taskPrompt.value = ''; await refreshTasks(); }
  catch (error) { ui.taskError.textContent = error.message; }
});
$('lock-button').onclick = async () => { await api('auth', { method: 'DELETE', body: '{}' }).catch(() => {}); showWelcome(); };
$('sign-out').onclick = () => $('lock-button').click();
$('pair-code').addEventListener('input', () => { const raw = ui.pairCode.value.replace(/[^a-z0-9]/gi, '').toUpperCase().slice(0, 12); ui.pairCode.value = raw.match(/.{1,4}/g)?.join('-') ?? ''; });
$('pair-dialog').querySelector('.dialog-x button').onclick = () => ui.pairDialog.close();
$('task-dialog').querySelector('.dialog-x button').onclick = () => ui.taskDialog.close();
$('artifact-dialog').querySelector('.dialog-x button').onclick = () => ui.artifactDialog.close();
async function enterWorkspace() {
  showApp(); currentId = '';
  const { conversations = [] } = await api('chat');
  if (conversations.length) await openConversation(conversations[0].id); else { ui.chatTitle.textContent = 'New conversation'; renderMessages(); await refreshConversations(); }
  await refreshTasks(); await refreshDevices(); startPolling();
}
async function boot() {
  try {
    const { configured } = await api('health');
    if (!configured) { setStatus('Relay storage needs setup'); return; }
    try { const auth = await api('auth'); if (auth.paired) await enterWorkspace(); else showWelcome(); }
    catch (error) { showWelcome(); if (error.message !== 'Pair this browser with Jarvis to continue.' && error.message !== 'Pair a Jarvis desktop before using Relay.') ui.pairError.textContent = error.message; }
  } catch { setStatus('Relay unavailable'); }
}
boot();
