/* CubaXnova Studio — interfaz web (sin framework, a propósito: fácil de leer y modificar). */
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const store = {
  get: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k, v) => { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch { /* sin almacenamiento */ } },
};
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const IMG_RE = /\.(png|jpe?g|gif|webp|svg)$/i;
const fileUrl = (p, dl) => `/api/files?path=${encodeURIComponent(p)}${dl ? '&download=1' : ''}`;
// Convierte los enlaces a archivos locales en enlaces que abren el archivo, y muestra las imágenes dentro del chat.
let codeSnippetId = 0;
function md(s) {
  const tpl = document.createElement('template');
  // RETURN_DOM_FRAGMENT: se usa el resultado ya limpio como DOM, sin volver a interpretar el HTML como texto.
  tpl.content.append(DOMPurify.sanitize(marked.parse(String(s ?? '')), { RETURN_DOM_FRAGMENT: true }));
  for (const a of tpl.content.querySelectorAll('a[href]')) {
    const href = a.getAttribute('href');
    if (/^(https?:|mailto:)/i.test(href)) { a.target = '_blank'; a.rel = 'noopener'; continue; }
    const url = `/api/files?path=${encodeURIComponent(href)}`;
    a.href = url; a.target = '_blank';
    if (IMG_RE.test(href.split('#')[0])) {
      const img = document.createElement('img');
      img.src = url; img.className = 'preview'; img.alt = href;
      img.onerror = () => img.remove();
      a.after(img);
    }
  }
  for (const img of tpl.content.querySelectorAll('img[src]')) {
    const src = img.getAttribute('src');
    if (/^https?:/i.test(src)) {
      // Imagen de otra web: no se carga sola (podría usarse para sacar datos). Se deja como enlace que tú decides abrir.
      const a = document.createElement('a');
      a.href = src; a.target = '_blank'; a.rel = 'noopener noreferrer';
      a.textContent = `🖼 imagen externa (${(() => { try { return new URL(src).host; } catch { return 'web'; } })()})`;
      img.replaceWith(a);
    } else if (!/^(data:|\/api\/files)/i.test(src)) img.src = `/api/files?path=${encodeURIComponent(src)}`;
  }
  for (const pre of tpl.content.querySelectorAll('pre')) {
    const code = pre.querySelector('code');
    if (!code) continue;
    const codeId = `code-snippet-${++codeSnippetId}`;
    code.id = codeId;

    const block = document.createElement('div');
    block.className = 'code-block';
    const toolbar = document.createElement('div');
    toolbar.className = 'code-toolbar';
    const copyButton = document.createElement('button');
    copyButton.type = 'button';
    copyButton.className = 'copy-code';
    copyButton.textContent = 'Copiar código';
    copyButton.setAttribute('command', '--copy-code');
    copyButton.setAttribute('commandfor', codeId);
    const status = document.createElement('span');
    status.className = 'copy-status';
    status.setAttribute('role', 'status');
    toolbar.append(status, copyButton);

    pre.parentNode.insertBefore(block, pre);
    block.append(toolbar, pre);
  }
  return tpl.innerHTML;
}

const copyFeedbackTimers = new WeakMap();
let lastCopyFeedback = '';

function reportCodeCopy(button, copied) {
  const status = button.parentElement?.querySelector('.copy-status');
  if (!status) return;
  clearTimeout(copyFeedbackTimers.get(button));
  button.removeAttribute('data-copied');
  button.removeAttribute('data-failed');
  const baseMessage = copied ? 'Código copiado' : 'No se pudo copiar';
  status.textContent = baseMessage === lastCopyFeedback ? `${baseMessage}\u00a0` : baseMessage;
  lastCopyFeedback = baseMessage;
  button.setAttribute(copied ? 'data-copied' : 'data-failed', '');
  copyFeedbackTimers.set(button, setTimeout(() => {
    button.removeAttribute('data-copied');
    button.removeAttribute('data-failed');
    status.textContent = '';
  }, 2200));
}

async function copyCode(button, target) {
  const text = target.matches('input, textarea') ? target.value : target.innerText;
  if (!text.trim()) return;
  try {
    await navigator.clipboard.writeText(text);
    reportCodeCopy(button, true);
  } catch {
    reportCodeCopy(button, false);
  }
}

if ('CommandEvent' in window) {
  document.addEventListener('command', (event) => {
    if (event.command !== '--copy-code' || !event.target || !event.source) return;
    copyCode(event.source, event.target);
  }, true);
} else {
  document.addEventListener('click', (event) => {
    const button = event.target.closest('button[command=\"--copy-code\"]');
    if (!button) return;
    const target = document.getElementById(button.getAttribute('commandfor'));
    if (target) copyCode(button, target);
  });
}

async function api(path, opts = {}) {
  const res = await fetch(`/api${path}`, {
    method: opts.method || 'GET',
    headers: opts.body ? { 'Content-Type': 'application/json' } : {},
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && path !== '/login') { showLogin(); throw new Error('No autenticado'); }
  if (!res.ok || data.error) throw new Error(data.error || `Error ${res.status}`);
  return data;
}

let library = { agents: [], skills: [] };
let provider = store.get('provider') === 'claude' ? 'claude' : 'codex';
let routeProfile = store.get('routeProfile') === 'freellmapi' ? 'freellmapi' : 'native';
$('#routeSelect').value = routeProfile;
let statusInfo = null;
function renderBrain() {
  const b = $('#brainBtn');
  b.textContent = provider === 'claude' ? '🧠 Claude' : '🧠 Codex';
  b.className = `btn ghost brain ${provider}`;
  b.title = provider === 'claude'
    ? `Cerebro: Claude Code${statusInfo && !statusInfo.claudeOk ? ' (sin sesión: npm run claude-login)' : ''}. Toca para cambiar a Codex.`
    : 'Cerebro: Codex. Toca para cambiar a Claude Code.';
}
let chatId = store.get('chatId');
let busy = false;

/* ---------------- Login ---------------- */
function showLogin() { $('#app').classList.add('hidden'); $('#login').classList.remove('hidden'); $('#password').focus(); }
$('#loginForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('#loginError').textContent = '';
  try { await api('/login', { method: 'POST', body: { password: $('#password').value } }); start(); }
  catch (err) { $('#loginError').textContent = err.message; }
});
$('#logout').addEventListener('click', async () => { await api('/logout', { method: 'POST' }).catch(() => {}); location.reload(); });

/* ---------------- Navegación ---------------- */
$$('.tab').forEach((t) => t.addEventListener('click', () => {
  $$('.tab').forEach((x) => x.classList.toggle('active', x === t));
  $$('.tabpane').forEach((p) => p.classList.toggle('hidden', p.id !== `tab-${t.dataset.tab}`));
  if (t.dataset.tab === 'chats') { loadChats(); loadSettings(); cargarPlantillas(); cargarMemoria(); }
  if (t.dataset.tab === 'files') loadFiles(currentDir);
  if (t.dataset.tab === 'rutinas') cargarRutinas();
}));
const openTab = (name) => $(`.tab[data-tab="${name}"]`).click();
$$('.bottomnav button').forEach((b) => b.addEventListener('click', () => {
  $('.layout').dataset.view = b.dataset.view;
  $$('.bottomnav button').forEach((x) => x.classList.toggle('active', x === b));
  if (b.dataset.view === 'terminal') setTimeout(fitTerm, 50);
  if (b.dataset.view === 'files') openTab('files');
  if (b.dataset.view === 'live') openTab('live');
  if (b.dataset.view === 'library' && ['files', 'live'].includes($('.tab.active')?.dataset.tab)) openTab('agents');
}));

/* ---------------- Librería: agentes y skills ---------------- */
async function loadLibrary() {
  library = await api('/library');
  renderAgents(); renderSkills(); renderAgentSelect(); loadTeams();
  cargarPlantillas();
}
let teams = [];
async function loadTeams() {
  if (!teams.length) teams = await api('/teams').catch(() => []);
  const have = new Set(library.agents.filter((a) => a.enabled).map((a) => a.id));
  $('#teams').innerHTML = teams.length ? `<div class="t-title">Equipos listos para usar</div>${teams.map((t) => {
    const on = t.agents.every((a) => have.has(a));
    return `<div class="team"><b>${esc(t.name)}</b>${on ? '<span class="badge ok">activo</span>'
      : `<button class="btn small" data-team="${esc(t.id)}">Instalar</button>`}<div class="desc">${esc(t.description)}</div></div>`;
  }).join('')}` : '';
}
$('#teams').addEventListener('click', async (e) => {
  const id = e.target.dataset.team;
  if (!id) return;
  e.target.disabled = true; e.target.textContent = 'Instalando…';
  try {
    const r = await api(`/teams/${id}/install`, { method: 'POST' });
    addNote(`👥 ${r.team} activo: ${r.enabled.join(', ')}${r.missing.length ? ` (no encontrados: ${r.missing.join(', ')})` : ''}. Abre un chat nuevo para usarlo.`);
    loadLibrary();
  } catch (err) { alert(err.message); e.target.disabled = false; e.target.textContent = 'Instalar'; }
});
$('#agentSearch').addEventListener('input', () => renderAgents());
$('#skillSearch').addEventListener('input', () => renderSkills());
const matches = (x, q) => !q || `${x.id} ${x.name} ${x.description}`.toLowerCase().includes(q);
const MAX_LIST = 80;
function renderList(sel, list, kind, q) {
  const items = [...list].sort((a, b) => (b.enabled - a.enabled) || a.name.localeCompare(b.name)).filter((x) => matches(x, q));
  $(sel).innerHTML = items.slice(0, MAX_LIST).map((x) => itemHTML(x, kind)).join('')
    + (items.length > MAX_LIST ? `<li class="more">…y ${items.length - MAX_LIST} más. Usa el buscador.</li>` : '')
    || '<p class="muted">Nada por aquí.</p>';
}

function itemHTML(x, kind) {
  const badge = kind === 'agent'
    ? `<span class="badge ${x.role === 'principal' ? 'main' : ''}">${x.role}</span>${x.source?.startsWith('github.com/') ? `<span class="badge">${esc(x.source.split('/')[1])}</span>` : ''}`
    : `<span class="badge">${esc(x.source.replace('github.com/', ''))}</span>`;
  return `<li class="item ${x.enabled ? '' : 'off'}">
    <div class="name">${esc(x.name)} ${badge}</div>
    <div class="actions">
      <label class="switch" title="${x.enabled ? 'Desactivar' : 'Activar'}"><input type="checkbox" data-toggle="${kind}:${x.id}" ${x.enabled ? 'checked' : ''}><span></span></label>
      ${x.builtin ? '' : `<button class="icon-btn" data-del="${kind}:${x.id}" title="Eliminar">✕</button>`}
    </div>
    <div class="desc">${esc(x.description)}</div>
  </li>`;
}
function renderAgents() { renderList('#agentList', library.agents, 'agent', $('#agentSearch').value.trim().toLowerCase()); }
function renderSkills() { renderList('#skillList', library.skills, 'skill', $('#skillSearch').value.trim().toLowerCase()); }
function renderAgentSelect() {
  const enabled = library.agents.filter((a) => a.enabled);
  const mains = enabled.filter((a) => a.role === 'principal');
  const opts = mains.length ? mains : enabled;
  const prev = store.get('agent');
  $('#agentSelect').innerHTML = opts.map((a) => `<option value="${esc(a.id)}">${esc(a.name)}</option>`).join('');
  if (opts.some((a) => a.id === prev)) $('#agentSelect').value = prev;
}
$('#agentSelect').addEventListener('change', (e) => store.set('agent', e.target.value));

document.addEventListener('change', async (e) => {
  const t = e.target.dataset?.toggle;
  if (!t) return;
  const [kind, id] = t.split(':');
  try { await api(`/${kind}s/${id}/toggle`, { method: 'POST', body: { enabled: e.target.checked } }); }
  catch (err) { alert(err.message); }
  loadLibrary();
});
document.addEventListener('click', async (e) => {
  if (e.target.classList?.contains('desc')) e.target.classList.toggle('open');
  const d = e.target.dataset?.del;
  if (!d) return;
  const [kind, id] = d.split(':');
  if (!confirm(`¿Eliminar ${kind === 'agent' ? 'el agente' : 'la skill'} "${id}"? Se borra del disco.`)) return;
  try { await api(`/${kind}s/${id}`, { method: 'DELETE' }); } catch (err) { alert(err.message); }
  loadLibrary();
});

const formData = (f) => Object.fromEntries(new FormData(f).entries());
$('#agentForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  try { await api('/agents', { method: 'POST', body: formData(e.target) }); e.target.reset(); e.target.closest('details').open = false; loadLibrary(); }
  catch (err) { alert(err.message); }
});
$('#skillForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  try { await api('/skills', { method: 'POST', body: formData(e.target) }); e.target.reset(); e.target.closest('details').open = false; loadLibrary(); }
  catch (err) { alert(err.message); }
});
$('#importPreset').addEventListener('change', (e) => {
  const custom = e.target.value === 'custom';
  $$('#importForm input').forEach((i) => i.classList.toggle('hidden', !custom));
});
$('#importForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const preset = $('#importPreset').value;
  const [repo, path] = preset === 'custom' ? [e.target.repo.value.trim(), e.target.path.value.trim()] : preset.split('|');
  const btn = e.target.querySelector('button');
  btn.disabled = true; btn.textContent = 'Importando…';
  try {
    const r = await api('/skills/import', { method: 'POST', body: { repo, path } });
    alert(r.imported.length ? `Importadas ${r.imported.length} skills (desactivadas). Actívalas las que quieras.` : 'No había skills nuevas.');
    loadLibrary();
  } catch (err) { alert(err.message); }
  btn.disabled = false; btn.textContent = 'Importar (llegan desactivadas)';
});

$('#agentImportPreset').addEventListener('change', (e) => {
  $$('#agentImportForm input').forEach((i) => i.classList.toggle('hidden', e.target.value !== 'custom'));
});
$('#agentImportForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const preset = $('#agentImportPreset').value;
  const [repo, path] = preset === 'custom' ? [e.target.repo.value.trim(), e.target.path.value.trim()] : preset.split('|');
  const btn = e.target.querySelector('button');
  btn.disabled = true; btn.textContent = 'Importando… (puede tardar)';
  try {
    const r = await api('/agents/import', { method: 'POST', body: { repo, path } });
    alert(r.imported.length ? `Importados ${r.imported.length} agentes (desactivados). Búscalos y activa los que quieras.` : 'No había agentes nuevos.');
    loadLibrary();
  } catch (err) { alert(err.message); }
  btn.disabled = false; btn.textContent = 'Importar (llegan desactivados)';
});

/* ---------------- Chats guardados ---------------- */
async function loadChats() {
  const chats = await api('/chats');
  $('#chatList').innerHTML = chats.map((c) => `<li class="item chat-item ${c.id === chatId ? 'current' : ''}" data-open="${c.id}">
    <div class="name">${esc(c.title || 'Sin título')}</div>
    <div class="actions"><button class="icon-btn" data-delchat="${c.id}" title="Borrar">✕</button></div>
    <div class="desc">${new Date(c.updated).toLocaleString()}</div></li>`).join('') || '<p class="muted">Aún no hay chats.</p>';
}
$('#chatList').addEventListener('click', async (e) => {
  const del = e.target.dataset.delchat;
  if (del) {
    e.stopPropagation();
    if (!confirm('¿Borrar este chat?')) return;
    await api(`/chats/${del}`, { method: 'DELETE' });
    if (del === chatId) newChat();
    return loadChats();
  }
  const li = e.target.closest('[data-open]');
  if (li) { await openChat(li.dataset.open); loadChats(); $('.bottomnav [data-view="chat"]').click(); }
});
// Buscar en todos los chats: resultados con el trozo donde sale; al pulsar se abre el chat en ese mensaje.
let buscarTimer = null;
$('#chatBuscar').addEventListener('input', () => {
  clearTimeout(buscarTimer);
  buscarTimer = setTimeout(buscarEnChats, 300);
});
async function buscarEnChats() {
  const q = $('#chatBuscar').value.trim();
  const ul = $('#chatResultados');
  ul.classList.toggle('hidden', q.length < 2);
  $('#chatList').classList.toggle('hidden', q.length >= 2);
  if (q.length < 2) { ul.innerHTML = ''; return; }
  try {
    const { resultados } = await api(`/buscar?q=${encodeURIComponent(q)}`);
    if ($('#chatBuscar').value.trim() !== q) return; // ya escribiste otra cosa
    const re = new RegExp(`(${q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`, 'gi');
    const marcar = (t) => String(t).split(re).map((p, i) => (i % 2 ? `<mark>${esc(p)}</mark>` : esc(p))).join('');
    ul.innerHTML = resultados.map((r) => `<li class="item chat-item" data-open="${esc(r.chatId)}" data-i="${r.hits[0]?.i ?? ''}">
      <div class="name">${marcar(r.title)}</div>
      ${r.hits.map((h) => `<div class="desc hit" data-i="${h.i}">${marcar(h.fragmento)}</div>`).join('')}
      <div class="desc">${new Date(r.updated).toLocaleString()}</div></li>`).join('')
      || '<p class="muted">No sale en ningún chat.</p>';
  } catch (err) { ul.innerHTML = `<p class="bad tiny">${esc(err.message)}</p>`; }
}
$('#chatResultados').addEventListener('click', async (e) => {
  const li = e.target.closest('[data-open]');
  if (!li) return;
  const i = e.target.closest('[data-i]')?.dataset.i;
  await openChat(li.dataset.open, i === '' || i == null ? null : Number(i));
  $('.bottomnav [data-view="chat"]').click();
});
$('#newChat').addEventListener('click', () => { newChat(); loadChats(); $('.bottomnav [data-view="chat"]').click(); });

function newChat() {
  chatId = null; store.set('chatId', null); setBusy(false);
  $('#messages').innerHTML = `<div class="empty"><h2>¿En qué trabajamos hoy?</h2><p class="muted">El agente principal reparte el trabajo entre los subagentes activos. Tú das las indicaciones.</p></div>`;
}
async function openChat(id, irA = null) {
  const c = await api(`/chats/${id}`).catch(() => null);
  if (!c || !c.messages) return newChat();
  chatId = c.id; store.set('chatId', chatId);
  setBusy(false);
  if (ws?.readyState === 1) ws.send(JSON.stringify({ type: 'attach', chatId }));
  $('#messages').innerHTML = '';
  const name = (id2) => library.agents.find((a) => a.id === id2)?.name || id2;
  c.messages.forEach((m, idx) => {
    const antes = box.lastElementChild;
    pintarGuardado(m, name);
    if (box.lastElementChild !== antes) box.lastElementChild.dataset.idx = idx;
  });
  // Viene de la búsqueda: se baja hasta ese mensaje y se resalta un momento.
  const dest = irA == null ? null : box.querySelector(`[data-idx="${irA}"]`);
  if (dest) { dest.classList.add('resaltado'); dest.scrollIntoView({ block: 'center' }); setTimeout(() => dest.classList.remove('resaltado'), 2500); }
  // Una pregunta de este chat que aún espera: se vuelve a pintar con su caja para contestar.
  for (const q of preguntasPendientes.values()) if (q.chatId === chatId) addPregunta(q, true);
}
/** Pinta un mensaje guardado de un chat. */
function pintarGuardado(m, name) {
  if (m.role === 'user') addMsg('user', 'Tú', m.text, m.files || []);
  else if (m.role === 'assistant') addMsg('', name(m.agent), m.text);
  else if (m.role === 'subagent') addMsg('sub', name(m.agent), m.text);
  else if (m.role === 'delegation') addDelegation(name(m.agent), m.text);
  else if (m.role === 'error') addMsg('err', 'Error', m.text);
  else if (m.role === 'snapshot') addSnapshot(m);
  else if (m.role === 'pregunta') addMsg('sub', `❓ ${name(m.agent)} pregunta`, m.text);
  else if (m.role === 'respuesta') addMsg('respuesta', 'Tu respuesta', m.text);
}

/* ---------------- Chat en vivo ---------------- */
const box = $('#messages');
const scroll = () => { box.scrollTop = box.scrollHeight; };
function clearEmpty() { $('.empty', box)?.remove(); }
function addMsg(cls, who, text, files = []) {
  clearEmpty();
  const el = document.createElement('div');
  el.className = `msg ${cls}`;
  const speakBtn = cls === 'user' || cls === 'err' || !('speechSynthesis' in window) ? '' : '<button class="speak" title="Leer en voz alta">🔊</button>';
  const filesHtml = files.length ? `<div class="files">${files.map((f) => (IMG_RE.test(f)
    ? `<a href="${fileUrl(f)}" target="_blank"><img src="${fileUrl(f)}" alt=""></a>`
    : `<a class="doc" href="${fileUrl(f)}" target="_blank">📄 ${esc(f.split('/').pop())}</a>`)).join('')}</div>` : '';
  el.innerHTML = `<div class="who">${esc(who)} ${speakBtn}</div><div class="body">${cls === 'user' ? esc(text).replace(/\n/g, '<br>') : md(text)}${filesHtml}</div>`;
  el.querySelector('.speak')?.addEventListener('click', () => speak(el.querySelector('.body').innerText));
  box.appendChild(el); scroll();
}
function addDelegation(name, task) {
  clearEmpty();
  const el = document.createElement('div');
  el.className = 'delegation';
  el.innerHTML = `↳ Delegado a <b>${esc(name)}</b>: ${esc(task)}`;
  box.appendChild(el); scroll();
}
let activity = null;
function activityBox() {
  if (!activity) { activity = document.createElement('div'); activity.className = 'activity'; box.appendChild(activity); }
  return activity;
}
const items = new Map();
function showItem(agent, it) {
  if (it.kind === 'agent_message') return; // se muestra completo al final
  const key = `${agent}:${it.id}`;
  let el = items.get(key);
  if (!el) { el = document.createElement('details'); items.set(key, el); activityBox().appendChild(el); }
  let title = ''; let detail = '';
  if (it.kind === 'command_execution') {
    const st = it.exitCode == null ? '…' : it.exitCode === 0 ? '<span class="ok">✔</span>' : `<span class="fail">✘ ${it.exitCode}</span>`;
    title = `${st} $ ${esc(it.command)}`; detail = it.output;
  } else if (it.kind === 'file_change') { title = `✎ ${esc((it.changes || []).join(', '))}`; }
  else if (it.kind === 'reasoning') { title = `💭 ${esc((it.text || '').split('\n')[0].slice(0, 120))}`; detail = it.text; }
  else if (it.kind === 'todo_list') { title = '☐ plan'; detail = (it.items || []).join('\n'); }
  else { title = `${esc(it.kind)} ${esc(it.text || '')}`; }
  el.innerHTML = `<summary>[${esc(agent)}] ${title}</summary>${detail ? `<pre>${esc(detail)}</pre>` : ''}`;
  box.appendChild(thinkingEl); scroll();
}
const thinkingEl = Object.assign(document.createElement('div'), { className: 'thinking', textContent: 'Trabajando' });

let ws;
let pendingSend = false;
let lastLiveAnswer = '';
let wantVoice = false;
let autoRead = store.get('autoRead') === '1';
const VOICE_RE = /(l[eé]e(me|melo|lo)|en voz alta|d[ií]melo en voz|h[aá]blame|resp[oó]ndeme en voz)/i;
function connectChat() {
  ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws/chat`);
  ws.onopen = () => ws.send(JSON.stringify({ type: 'attach', chatId }));
  ws.onmessage = (e) => {
    const ev = JSON.parse(e.data);
    if (ev.type === 'queue') { renderQueue(ev.items, ev.running); return; }
    if (ev.type === 'queued') { pendingSend = false; addNote(`⏳ En cola (posición ${ev.position}). Empezará cuando termine la tarea actual.`); return; }
    if (ev.type === 'chat') {
      if (!pendingSend) return;
      pendingSend = false; chatId = ev.chatId; store.set('chatId', chatId); return;
    }
    // Las preguntas de permiso se enseñan siempre, aunque estés mirando otro chat: la tarea está parada esperándote.
    if (ev.type === 'permiso') { addPermiso(ev); return; }
    if (ev.type === 'permiso-resuelto') { permisoResuelto(ev); return; }
    if (ev.type === 'pregunta') { addPregunta(ev); return; }
    if (ev.type === 'pregunta-resuelta') { preguntaResuelta(ev); return; }
    if (ev.type === 'panel') { renderPanel(ev); return; }
    if (ev.chatId && ev.chatId !== chatId) return; // es de otro chat
    if (ev.type === 'running') { setBusy(true); thinkingEl.textContent = 'Trabajando (sigue en el servidor)'; box.appendChild(thinkingEl); scroll(); }
    else if (ev.type === 'turn') { activity = null; items.clear(); thinkingEl.textContent = `${ev.name} trabajando`; box.appendChild(thinkingEl); scroll(); }
    else if (ev.type === 'item') showItem(ev.agent, ev.item);
    else if (ev.type === 'message') {
      if (ev.text) addMsg(ev.sub ? 'sub' : '', ev.name, ev.text);
      activity = null;
      if (!ev.sub && ev.text) lastLiveAnswer = ev.text;
    }
    else if (ev.type === 'delegation') { addDelegation(ev.name, ev.task); activity = null; items.clear(); thinkingEl.textContent = `${ev.name} trabajando`; box.appendChild(thinkingEl); }
    else if (ev.type === 'error') addMsg('err', 'Error', ev.text);
    else if (ev.type === 'idle') {
      setBusy(false);
      // Leer en voz alta la respuesta final si está activado o si lo pediste en el mensaje.
      if (lastLiveAnswer && !ev.quiet && (autoRead || wantVoice)) speak(lastLiveAnswer, true);
      lastLiveAnswer = ''; wantVoice = false;
    }
    else if (ev.type === 'snapshot') addSnapshot(ev);
  };
  ws.onclose = () => { thinkingEl.remove(); setTimeout(connectChat, 2000); };
}
function setBusy(v) {
  busy = v;
  // Enviar sigue visible: si hay una tarea en marcha, el mensaje va a la cola.
  $('#stop').classList.toggle('hidden', !v);
  if (!v) thinkingEl.remove();
}

const input = $('#input');
input.addEventListener('input', () => { input.style.height = 'auto'; input.style.height = `${Math.min(input.scrollHeight, 200)}px`; });
input.addEventListener('keydown', (e) => {
  if (manejarTeclaSugerencias(e)) return;
  if (e.key === 'Enter' && !e.shiftKey && !matchMedia('(max-width: 900px)').matches) { e.preventDefault(); $('#composer').requestSubmit(); }
});
$('#composer').addEventListener('submit', async (e) => {
  e.preventDefault();
  let text = input.value.trim();
  if ((!text && !attachments.length) || ws?.readyState !== 1) return;
  if (attachments.some((a) => !a.path)) return; // aún subiendo
  // Comando rápido (/revisar …): se cambia por su instrucción guardada antes de enviarlo.
  let agent = $('#agentSelect').value;
  if (/^\/[a-z0-9]/i.test(text)) {
    const x = await api('/plantillas/expandir', { method: 'POST', body: { texto: text } }).catch(() => null);
    if (x?.texto) { text = x.texto; if (x.agent && library.agents.some((a) => a.id === x.agent && a.enabled)) agent = x.agent; }
    ocultarSugerencias();
  }
  const files = attachments.map((a) => a.path);
  addMsg('user', 'Tú', text || 'Mira los archivos adjuntos.', files);
  pendingSend = true;
  if (VOICE_RE.test(text)) wantVoice = true;
  ws.send(JSON.stringify({ type: 'send', text, files, chatId, provider, agent, routeProfile }));
  input.value = ''; input.style.height = 'auto';
  attachments = []; renderAttachments();
  setBusy(true);
});

/* ---------------- Adjuntar archivos ---------------- */
let attachments = []; // { name, path|null, preview }
function renderAttachments() {
  const row = $('#attachRow');
  row.classList.toggle('hidden', !attachments.length);
  row.innerHTML = attachments.map((a, i) => `<div class="chip ${a.path ? '' : 'up'}">
    ${a.preview ? `<img src="${a.preview}" alt="">` : '📄'}<span>${esc(a.path ? a.name : 'Subiendo…')}</span>
    <button type="button" data-rm="${i}" title="Quitar">✕</button></div>`).join('');
}
$('#attachRow').addEventListener('click', (e) => {
  if (e.target.dataset.rm !== undefined) { attachments.splice(+e.target.dataset.rm, 1); renderAttachments(); }
});
async function uploadFiles(list) {
  for (const file of list) {
    if (file.size > 25 * 1024 * 1024) { alert(`${file.name} pasa de 25 MB`); continue; }
    const a = { name: file.name, path: null, preview: file.type.startsWith('image/') ? URL.createObjectURL(file) : '' };
    attachments.push(a); renderAttachments();
    try {
      const res = await fetch('/api/upload', { method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'X-Filename': encodeURIComponent(file.name) }, body: file });
      const data = await res.json();
      if (!res.ok || data.error) throw new Error(data.error || 'Error al subir');
      a.path = data.path;
    } catch (err) {
      attachments = attachments.filter((x) => x !== a);
      alert(`No se pudo subir ${file.name}: ${err.message}`);
    }
    renderAttachments();
  }
}
$('#attachBtn').addEventListener('click', () => $('#fileInput').click());
$('#fileInput').addEventListener('change', (e) => { uploadFiles([...e.target.files]); e.target.value = ''; });
// Pegar una captura con Ctrl+V en el cuadro de texto
input.addEventListener('paste', (e) => {
  const files = [...(e.clipboardData?.files || [])];
  if (files.length) { e.preventDefault(); uploadFiles(files); }
});

/* ---------------- Voz: dictar y escuchar ---------------- */
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
let rec = null;
if (SR) {
  $('#micBtn').classList.remove('hidden');
  $('#micBtn').addEventListener('click', () => {
    if (rec) { rec.stop(); return; }
    rec = new SR();
    rec.lang = 'es-ES';
    rec.interimResults = true;
    rec.continuous = true;
    const before = input.value ? `${input.value.trim()} ` : '';
    rec.onresult = (ev) => {
      let txt = '';
      for (const r of ev.results) txt += r[0].transcript;
      input.value = before + txt;
      input.dispatchEvent(new Event('input'));
    };
    rec.onerror = (ev) => {
      if (ev.error === 'not-allowed') alert('Permite el micrófono para esta página en el navegador.');
      else if (ev.error === 'network') alert('El dictado necesita conexión con el servicio de voz del navegador y no está disponible. Usa el micrófono del teclado del móvil.');
    };
    rec.onend = () => { rec = null; $('#micBtn').classList.remove('rec'); };
    $('#micBtn').classList.add('rec');
    rec.start();
  });
}
function speak(text, auto = false) {
  if (!('speechSynthesis' in window)) return;
  if (speechSynthesis.speaking) { speechSynthesis.cancel(); if (!auto) return; } // pulsar otra vez = parar
  const u = new SpeechSynthesisUtterance(text.replace(/[#*`_>|]/g, ' ').slice(0, 4000));
  u.lang = 'es-ES';
  const v = speechSynthesis.getVoices().find((x) => x.lang?.startsWith('es'));
  if (v) u.voice = v;
  speechSynthesis.speak(u);
}

$('#stop').addEventListener('click', () => ws?.send(JSON.stringify({ type: 'stop' })));

/* ---------------- Cola de tareas ---------------- */
function addNote(text) {
  clearEmpty();
  const el = document.createElement('div');
  el.className = 'delegation';
  el.textContent = text;
  box.appendChild(el); scroll();
}
function renderQueue(items, running) {
  const q = $('#queueBox');
  if (!items.length && !running) { q.classList.add('hidden'); q.innerHTML = ''; }
  else {
    q.classList.remove('hidden');
    const duration = ms => {
      const sec = Math.max(0, Math.floor(ms / 1000));
      return [Math.floor(sec / 3600), Math.floor(sec / 60) % 60, sec % 60].map(n => String(n).padStart(2, '0')).join(':');
    };
    const elapsed = running?.startedAt ? Date.now() - running.startedAt : 0;
    const idle = running?.lastActivityAt ? Date.now() - running.lastActivityAt : 0;
    const monitor = running ? `<div class="q-monitor"><b>${running.cancelling ? 'Cancelando…' : idle >= 120000 ? 'Sin actividad visible' : 'Tarea activa'}</b>
      · ${esc(running.provider === 'claude' ? 'Claude Code' : 'Codex')} · ${esc(running.routeProfile === 'freellmapi' ? 'FreeLLMAPI' : 'Nativo')}
      <div>${esc(running.model || 'Predeterminado')} · ${esc(running.phase || 'Ejecutando')}</div>
      <div>Tiempo: ${duration(elapsed)} · Último evento hace: ${duration(idle)}</div></div>` : '';
    q.innerHTML = monitor + `<div class="q-title">Cola: ${items.length} tarea${items.length > 1 ? 's' : ''} esperando${running ? ` · ahora: <span class="q-run">${esc(running.title)}</span>` : ''}</div>`
      + items.map((it, i) => `<div class="q-item"><b>${i + 1}.</b><span title="${esc(it.text)}">${esc(it.text)}</span>
        <button class="icon-btn" data-unqueue="${esc(it.id)}" title="Quitar de la cola">✕</button></div>`).join('');
  }
  $('#send').textContent = running ? 'A la cola' : 'Enviar';
  $('#send').classList.remove('hidden');
}
/* ---------------- Modo "pregúntame antes" ---------------- */
const permisoEls = new Map();
const MOTIVO = { si: '✔ Permitido', no: '✘ No permitido', tiempo: '⌛ Sin respuesta en 15 min: no se ejecutó', detenido: '■ Tarea detenida: no se ejecutó' };
function addPermiso(p) {
  if (permisoEls.get(p.id)?.isConnected) return; // si cambiaste de chat, la tarjeta se vuelve a pintar
  clearEmpty();
  const el = document.createElement('div');
  el.className = 'permiso';
  const otro = p.chatId && p.chatId !== chatId ? '<span class="muted tiny">(de otro chat)</span>' : '';
  el.innerHTML = `<div class="row"><b>🛑 La IA pide permiso</b> ${otro}</div>
    <pre>${esc(p.cmd)}</pre><div class="muted tiny">en ${esc(p.cwd)}</div>
    <div class="row acts"><button class="btn small danger-btn" data-ok="1">Permitir</button><button class="btn small" data-ok="0">No</button></div>`;
  el.addEventListener('click', (e) => {
    const ok = e.target.dataset?.ok;
    if (ok == null || ws?.readyState !== 1) return;
    el.querySelectorAll('button').forEach((b) => { b.disabled = true; });
    ws.send(JSON.stringify({ type: 'permiso', id: p.id, ok: ok === '1' }));
  });
  permisoEls.set(p.id, el);
  box.appendChild(el); scroll();
  if (document.hidden && 'Notification' in window && Notification.permission === 'granted') {
    try { new Notification('🛑 Studio pide permiso', { body: p.cmd.slice(0, 120) }); } catch { /* sin avisos */ }
  }
}
function permisoResuelto(ev) {
  const el = permisoEls.get(ev.id);
  if (!el) return;
  el.classList.add(ev.ok ? 'ok' : 'no');
  const acts = el.querySelector('.acts');
  if (acts) acts.outerHTML = `<div class="muted tiny">${MOTIVO[ev.motivo] || (ev.ok ? MOTIVO.si : MOTIVO.no)}</div>`;
  permisoEls.delete(ev.id);
}

/* ---------------- Preguntas de los agentes (@preguntar) ---------------- */
const preguntaEls = new Map();
const preguntasPendientes = new Map();
function enviarRespuesta(id, texto) {
  if (!texto.trim() || ws?.readyState !== 1) return false;
  ws.send(JSON.stringify({ type: 'pregunta', id, respuesta: texto.trim() }));
  return true;
}
function addPregunta(q, repintar = false) {
  preguntasPendientes.set(q.id, q);
  if (preguntaEls.get(q.id)?.isConnected) return;
  clearEmpty();
  const el = document.createElement('div');
  el.className = 'pregunta';
  const otro = q.chatId && q.chatId !== chatId ? '<span class="muted tiny">(de otro chat)</span>' : '';
  el.innerHTML = `<div class="row"><b>❓ ${esc(q.name)} pregunta</b> ${otro}</div>
    <div class="body">${md(q.pregunta)}</div>
    <div class="acts stack"><textarea rows="2" placeholder="Tu respuesta…"></textarea>
    <div class="row"><button class="btn primary small" data-responder>Responder</button>
    <span class="muted tiny">La tarea espera tu respuesta (30 min como máximo).</span></div></div>`;
  el.querySelector('[data-responder]').addEventListener('click', () => {
    const t = el.querySelector('textarea');
    if (enviarRespuesta(q.id, t.value)) el.querySelectorAll('button, textarea').forEach((b) => { b.disabled = true; });
  });
  preguntaEls.set(q.id, el);
  box.appendChild(el); scroll();
  if (!repintar && document.hidden && 'Notification' in window && Notification.permission === 'granted') {
    try { new Notification(`❓ ${q.name} pregunta`, { body: q.pregunta.slice(0, 140) }); } catch { /* sin avisos */ }
  }
}
const MOTIVO_PREGUNTA = { tiempo: '⌛ Sin respuesta en 30 min: siguió con lo más prudente', detenido: '■ Tarea detenida' };
function preguntaResuelta(ev) {
  preguntasPendientes.delete(ev.id);
  const el = preguntaEls.get(ev.id);
  if (!el) return;
  el.classList.add(ev.respuesta ? 'ok' : 'no');
  const acts = el.querySelector('.acts');
  if (acts) acts.outerHTML = ev.respuesta ? `<div class="tiny"><b>Tu respuesta:</b> ${esc(ev.respuesta)}</div>` : `<div class="muted tiny">${MOTIVO_PREGUNTA[ev.motivo] || 'Cerrada'}</div>`;
  preguntaEls.delete(ev.id);
}

/* ---------------- En vivo: quién trabaja en qué y qué te necesita ---------------- */
const ESTADO = {
  trabajando: '🟢 Trabajando', esperando: '⏳ Espera a sus ayudantes', permiso: '🛑 Espera tu permiso', pregunta: '❓ Espera tu respuesta',
  terminado: '✅ Terminado', fallo: '❌ Falló', detenido: '■ Detenido',
};
const hace = (t) => {
  const s = Math.max(0, Math.round((Date.now() - t) / 1000));
  if (s < 60) return `${s} s`;
  if (s < 3600) return `${Math.floor(s / 60)} min`;
  if (s < 86400) return `${Math.floor(s / 3600)} h`;
  return `${Math.floor(s / 86400)} d`;
};
function irAlChat(id) {
  if (!id) return;
  openChat(id).then(() => $('.bottomnav [data-view="chat"]').click());
}
function needCard(n) {
  const el = document.createElement('div');
  el.className = `need-card ${n.tipo}`;
  el.dataset.id = n.id;
  const abrir = n.chatId ? '<button class="btn small" data-abrir>Abrir chat</button>' : '';
  if (n.tipo === 'permiso') {
    el.innerHTML = `<b>🛑 ${esc(n.agente)} pide permiso</b><pre>${esc(n.texto)}</pre><div class="muted tiny">en ${esc(n.detalle)} · hace ${hace(n.at)}</div>
      <div class="row"><button class="btn small danger-btn" data-ok="1">Permitir</button><button class="btn small" data-ok="0">No</button>${abrir}</div>`;
  } else if (n.tipo === 'pregunta') {
    el.innerHTML = `<b>❓ ${esc(n.agente)} pregunta</b><div>${esc(n.texto)}</div>
      <textarea rows="2" placeholder="Tu respuesta…"></textarea>
      <div class="row"><button class="btn primary small" data-responder>Responder</button>${abrir}</div>`;
  } else {
    el.innerHTML = `<b>❌ Falló: ${esc(n.texto)}</b>${n.detalle ? `<pre>${esc(n.detalle)}</pre>` : ''}<div class="muted tiny">hace ${hace(n.at)}</div>
      <div class="row">${abrir}<button class="btn small" data-visto>Visto</button></div>`;
  }
  el.addEventListener('click', (e) => {
    const t = e.target;
    if (t.dataset.abrir !== undefined) return irAlChat(n.chatId);
    if (ws?.readyState !== 1) return;
    if (t.dataset.ok != null) { el.querySelectorAll('button').forEach((b) => { b.disabled = true; }); ws.send(JSON.stringify({ type: 'permiso', id: n.id, ok: t.dataset.ok === '1' })); }
    if (t.dataset.responder !== undefined && enviarRespuesta(n.id, el.querySelector('textarea').value)) el.querySelectorAll('button, textarea').forEach((b) => { b.disabled = true; });
    if (t.dataset.visto !== undefined) ws.send(JSON.stringify({ type: 'visto', id: n.id }));
  });
  return el;
}
function renderNecesitan(lista) {
  const nb = $('#needBox');
  // Solo se añaden o quitan tarjetas: así no se borra lo que estés escribiendo en una respuesta.
  const ids = new Set(lista.map((n) => n.id));
  for (const el of $$('.need-card', nb)) if (!ids.has(el.dataset.id)) el.remove();
  const tengo = new Set($$('.need-card', nb).map((el) => el.dataset.id));
  for (const n of lista) if (!tengo.has(n.id)) nb.appendChild(needCard(n));
  let head = $('.need-title, .need-none', nb);
  if (!head) { head = document.createElement('div'); nb.prepend(head); }
  head.className = lista.length ? 'need-title' : 'need-none';
  head.textContent = lista.length ? `Te necesitan (${lista.length})` : 'Nada te espera ahora.';
  for (const b of $$('[data-need-count]')) { b.textContent = lista.length; b.classList.toggle('hidden', !lista.length); }
  document.title = lista.length ? `(${lista.length}) CubaXnova Studio` : 'CubaXnova Studio';
}
function agenteHTML(a) {
  return `<div class="agente ${esc(a.estado)} ${a.parent ? 'hijo' : ''}">
    <div class="a-top"><b>${esc(a.name)}</b><span class="a-est">${ESTADO[a.estado] || esc(a.estado)}</span>
      <span class="muted tiny">${a.endedAt ? '' : `desde hace ${hace(a.startedAt)}`}</span></div>
    ${a.task ? `<div class="a-task">Tarea: ${esc(a.task)}</div>` : ''}
    ${a.estado === 'terminado' || a.estado === 'fallo' ? (a.resultado ? `<div class="a-paso">${esc(a.resultado)}</div>` : '') : a.paso ? `<div class="a-paso">${esc(a.paso)}</div>` : ''}
  </div>`;
}
function renderPanel(p) {
  renderNecesitan(p.necesitan || []);
  const now = $('#liveNow');
  const a = p.activo;
  now.innerHTML = a ? `<div class="live-head"><b>${esc(a.title)}</b>
      <span class="muted tiny">${esc(a.provider === 'claude' ? 'Claude Code' : 'Codex')} · ${esc(a.routeProfile === 'freellmapi' ? 'FreeLLMAPI' : 'Nativo')} · empezó hace ${hace(a.startedAt)}${a.cancelling ? ' · cancelando…' : ''}</span>
      ${a.chatId ? `<button class="btn small" data-abrir="${esc(a.chatId)}">Abrir chat</button>` : ''}</div>
      ${(a.agentes || []).map(agenteHTML).join('') || '<p class="muted tiny">Preparando…</p>'}`
    : '<p class="muted">Ningún agente está trabajando.</p>';
  const cola = p.cola || [];
  $('#liveQueue').innerHTML = cola.length ? `<div class="muted tiny">En cola: ${cola.map((c, i) => `${i + 1}. ${c.rutina ? `⏰ ${esc(c.rutina)}` : `${c.origen === 'telegram' ? '📱 ' : ''}${esc(c.text.slice(0, 60))}`}`).join(' · ')}</div>` : '';
  const rec = p.recientes || [];
  $('#liveRecent').innerHTML = rec.map((r) => `<li class="item" data-abrir="${esc(r.chatId || '')}">
    <div class="name">${ESTADO[r.estado]?.split(' ')[0] || ''} ${esc(r.title)}</div>
    <div class="desc">hace ${hace(r.endedAt)} · ${esc((r.agentes || []).map((x) => x.name.split(' · ')[0]).join(', '))}</div></li>`).join('')
    || '<p class="muted">Aún no hay tareas terminadas.</p>';
}
$('#liveNow').addEventListener('click', (e) => { const id = e.target.dataset.abrir; if (id) irAlChat(id); });
$('#liveRecent').addEventListener('click', (e) => { const li = e.target.closest('[data-abrir]'); if (li?.dataset.abrir) irAlChat(li.dataset.abrir); });

$('#queueBox').addEventListener('click', (e) => {
  const id = e.target.dataset.unqueue;
  if (id && ws?.readyState === 1) ws.send(JSON.stringify({ type: 'unqueue', id }));
});

/* ---------------- Comandos rápidos (/revisar…) y memoria del proyecto ---------------- */
let plantillas = [];
async function cargarPlantillas() {
  plantillas = await api('/plantillas').catch(() => plantillas);
  const activos = library.agents.filter((a) => a.enabled);
  $('#cmdList').innerHTML = plantillas.map((p) => `<li class="item" data-id="${esc(p.id)}">
    <div class="name"><b>/${esc(p.id)}</b> · ${esc(p.nombre)}</div>
    <div class="desc">${esc(p.texto.slice(0, 140))}${p.agent ? ` · ${esc(library.agents.find((a) => a.id === p.agent)?.name || p.agent)}` : ''}</div>
    <div class="row"><button class="btn ghost small" data-c="editar" type="button">Editar</button><button class="btn ghost small" data-c="borrar" type="button">Borrar</button></div></li>`).join('')
    || '<p class="muted tiny">No tienes comandos. Crea uno abajo.</p>';
  const sel = cmdCampo('agent');
  const prev = sel.value;
  sel.innerHTML = '<option value="">El que tengas elegido</option>' + activos.map((a) => `<option value="${esc(a.id)}">${esc(a.name)}</option>`).join('');
  if ([...sel.options].some((o) => o.value === prev)) sel.value = prev;
}
const cmdCampo = (n) => $('#cmdForm').elements.namedItem(n);
function cmdMsg(t, ok) { const el = $('#cmdMsg'); el.textContent = t; el.className = `tiny ${ok ? 'ok' : 'bad'}`; }
function limpiarCmd() { $('#cmdForm').reset(); cmdCampo('antes').value = ''; $('#cmdCancel').classList.add('hidden'); }
$('#cmdCancel').addEventListener('click', limpiarCmd);
$('#cmdList').addEventListener('click', async (e) => {
  const btn = e.target.closest('button');
  const p = plantillas.find((x) => x.id === btn?.closest('[data-id]')?.dataset.id);
  if (!p) return;
  if (btn.dataset.c === 'editar') {
    cmdCampo('antes').value = p.id; cmdCampo('cid').value = p.id; cmdCampo('nombre').value = p.nombre;
    cmdCampo('agent').value = p.agent || ''; cmdCampo('texto').value = p.texto;
    $('#cmdCancel').classList.remove('hidden');
    cmdCampo('cid').focus();
  }
  if (btn.dataset.c === 'borrar' && confirm(`¿Borrar el comando /${p.id}?`)) {
    try { await api(`/plantillas/${encodeURIComponent(p.id)}`, { method: 'DELETE' }); await cargarPlantillas(); } catch (err) { cmdMsg(err.message, false); }
  }
});
$('#cmdForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const p = await api('/plantillas', { method: 'POST', body: {
      antes: cmdCampo('antes').value || undefined, id: cmdCampo('cid').value, nombre: cmdCampo('nombre').value,
      agent: cmdCampo('agent').value || null, texto: cmdCampo('texto').value } });
    limpiarCmd();
    cmdMsg(`Guardado. Escribe /${p.id} en el chat para usarlo.`, true);
    await cargarPlantillas();
  } catch (err) { cmdMsg(err.message, false); }
});

// Sugerencias al escribir "/" al principio del mensaje.
let sugSel = 0;
function ocultarSugerencias() { $('#cmdSuggest').classList.add('hidden'); }
function sugerencias() {
  const m = /^\/([a-z0-9-]*)$/i.exec(input.value);
  return m ? plantillas.filter((p) => p.id.startsWith(m[1].toLowerCase())) : [];
}
function pintarSugerencias() {
  const l = sugerencias();
  const box = $('#cmdSuggest');
  if (!l.length) return ocultarSugerencias();
  sugSel = Math.min(sugSel, l.length - 1);
  box.innerHTML = l.map((p, i) => `<li role="option" data-id="${esc(p.id)}" class="${i === sugSel ? 'sel' : ''}"><b>/${esc(p.id)}</b> · ${esc(p.nombre)}</li>`).join('');
  box.classList.remove('hidden');
}
function elegirSugerencia(id) { input.value = `/${id} `; ocultarSugerencias(); input.focus(); }
function manejarTeclaSugerencias(e) {
  if ($('#cmdSuggest').classList.contains('hidden')) return false;
  const l = sugerencias();
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { sugSel = (sugSel + (e.key === 'ArrowDown' ? 1 : l.length - 1)) % l.length; pintarSugerencias(); e.preventDefault(); return true; }
  if ((e.key === 'Tab' || e.key === 'Enter') && l[sugSel]) { elegirSugerencia(l[sugSel].id); e.preventDefault(); return true; }
  if (e.key === 'Escape') { ocultarSugerencias(); return true; }
  return false;
}
input.addEventListener('input', () => { sugSel = 0; pintarSugerencias(); });
$('#cmdSuggest').addEventListener('click', (e) => { const li = e.target.closest('[data-id]'); if (li) elegirSugerencia(li.dataset.id); });

// Memoria del proyecto
function memMsg(t, ok) { const el = $('#memMsg'); el.textContent = t; el.className = `tiny ${ok ? 'ok' : 'bad'}`; }
function memContar() {
  const n = $('#memText').value.length;
  $('#memCount').textContent = `${n} / 8000`;
}
async function cargarMemoria() {
  const m = await api('/memoria').catch(() => null);
  if (!m) return;
  if (document.activeElement !== $('#memText')) $('#memText').value = m.texto;
  $('#memState').textContent = m.texto.trim() ? 'activa' : 'vacía';
  $('#memState').classList.toggle('ok', Boolean(m.texto.trim()));
  memContar();
}
$('#memText').addEventListener('input', memContar);
$('#memSave').addEventListener('click', async () => {
  try {
    await api('/memoria', { method: 'POST', body: { texto: $('#memText').value } });
    memMsg('Guardada. Los agentes la leen al empezar cada chat nuevo.', true);
    await cargarMemoria();
  } catch (err) { memMsg(err.message, false); }
});

/* ---------------- Rutinas: agentes que arrancan solos ---------------- */
const DIA_CORTO = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'];
const ORIGEN = { horario: 'por horario', webhook: 'por webhook', github: 'por GitHub', mano: 'a mano', cadena: 'tras otra rutina' };
const CUANDO = { ok: 'si terminó bien', fallo: 'si falló', siempre: 'siempre' };
const tieneGancho = (r) => r.tipo === 'webhook' || r.tipo === 'github';
// Los campos se leen con elements.namedItem: form.id es el id del formulario, no el campo.
const campo = (n) => $('#rutForm').elements.namedItem(n);
let rutinasData = { rutinas: [], pausadas: false, zona: 'America/Havana', maxTotal: 40 };
const ganchoUrl = (id) => `${location.origin}/gancho/${id}`;
function cuandoTexto(r) {
  if (r.tipo === 'github') return 'Cuando falla el CI de GitHub';
  if (r.tipo === 'webhook') return 'Cuando la llama otro servicio';
  if (r.tipo === 'cadena') return `Después de "${rutinasData.rutinas.find((x) => x.id === r.tras?.id)?.nombre || 'una rutina borrada'}", ${CUANDO[r.tras?.cuando] || ''}`;
  if (r.horario?.modo === 'cada') return `Cada ${r.horario.cadaHoras} h${r.proximaEn ? ` · próxima ${new Date(r.proximaEn).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' })}` : ''}`;
  const d = r.horario?.dias || [];
  const dias = d.length === 7 ? 'todos los días' : d.join() === '1,2,3,4,5' ? 'de lunes a viernes' : d.map((x) => DIA_CORTO[x]).join(', ');
  return `A las ${r.horario?.hora}, ${dias}`;
}
function rutinaHTML(r) {
  const agente = library.agents.find((a) => a.id === r.agent)?.name || 'Agente principal';
  const gancho = tieneGancho(r)
    ? `<div class="r-meta">Dirección: <code>${esc(ganchoUrl(r.id))}</code> <button class="btn ghost small" data-copiar="${esc(ganchoUrl(r.id))}">Copiar</button></div>` : '';
  return `<li class="item rutina ${r.activa ? '' : 'apagada'}" data-id="${esc(r.id)}">
    <div class="name">⏰ ${esc(r.nombre)} ${r.activa ? '' : '<span class="badge">apagada</span>'}</div>
    <div class="r-meta">${esc(cuandoTexto(r))} · ${esc(agente)} · ${r.provider === 'claude' ? 'Claude' : 'Codex'}</div>
    <div class="r-meta">Hoy ${r.hoy}/${r.maxDia}${r.ultima ? ` · última hace ${hace(r.ultima.at)} (${ORIGEN[r.ultima.origen] || esc(r.ultima.origen)})` : ' · aún no ha corrido'}</div>
    ${gancho}
    <div class="row">
      <button class="btn small" data-r="ejecutar">▶ Ejecutar ahora</button>
      <button class="btn small" data-r="editar">Editar</button>
      <button class="btn small" data-r="activa">${r.activa ? 'Apagar' : 'Encender'}</button>
      ${tieneGancho(r) ? '<button class="btn small" data-r="clave">Nueva clave</button>' : ''}
      <button class="btn small" data-r="borrar">Borrar</button>
    </div>
    ${r.historial?.length ? `<details><summary>Últimas veces</summary><ul>${r.historial.map((h) => `<li>hace ${hace(h.at)} · ${ORIGEN[h.origen] || esc(h.origen)} · ${esc(h.resultado)}</li>`).join('')}</ul></details>` : ''}
  </li>`;
}
async function cargarRutinas() {
  try { rutinasData = await api('/rutinas'); } catch (err) { $('#rutResumen').textContent = err.message; return; }
  const { rutinas, pausadas, zona, maxTotal } = rutinasData;
  $('#rutPausa').checked = pausadas;
  if (document.activeElement !== $('#rutZona')) $('#rutZona').value = zona;
  const hoy = rutinas.reduce((n, r) => n + r.hoy, 0);
  $('#rutResumen').textContent = rutinas.length
    ? `${rutinas.filter((r) => r.activa).length} activas de ${rutinas.length} · hoy han arrancado ${hoy} de ${maxTotal} como máximo${pausadas ? ' · EN PAUSA' : ''}`
    : 'Aún no tienes rutinas. Crea una abajo: por ejemplo, que el revisor mire los commits cada mañana.';
  $('#rutList').innerHTML = rutinas.map(rutinaHTML).join('');
  rellenarAgentesRutina();
  rellenarTras();
}
/** Las rutinas que pueden ir antes en una cadena (todas menos la que editas). */
function rellenarTras() {
  const sel = campo('trasId');
  const prev = sel.value;
  const otras = rutinasData.rutinas.filter((x) => x.id !== campo('rid').value);
  sel.innerHTML = otras.length ? otras.map((x) => `<option value="${esc(x.id)}">${esc(x.nombre)}</option>`).join('') : '<option value="">(primero crea otra rutina)</option>';
  if ([...sel.options].some((o) => o.value === prev)) sel.value = prev;
}
function rellenarAgentesRutina() {
  const sel = campo('agent');
  const prev = sel.value;
  const activos = library.agents.filter((a) => a.enabled);
  sel.innerHTML = '<option value="">Agente principal</option>' + activos.map((a) => `<option value="${esc(a.id)}">${esc(a.name)}</option>`).join('');
  if ([...sel.options].some((o) => o.value === prev)) sel.value = prev;
}
function rutMsg(text, ok) { const el = $('#rutMsg'); el.textContent = text; el.className = `tiny ${ok ? 'ok' : 'bad'}`; }
function verCamposRutina() {
  const f = $('#rutForm');
  const tipo = campo('tipo').value; const modo = campo('modo').value;
  $$('[data-solo]', f).forEach((el) => el.classList.toggle('hidden', el.dataset.solo !== tipo));
  $$('[data-modo]', f).forEach((el) => el.classList.toggle('hidden', el.dataset.modo !== modo));
}
campo('tipo').addEventListener('change', verCamposRutina);
campo('modo').addEventListener('change', verCamposRutina);
function limpiarFormRutina() {
  const f = $('#rutForm');
  f.reset(); campo('rid').value = '';
  rellenarTras();
  $('#rutSummary').textContent = '+ Nueva rutina';
  $('#rutCancel').classList.add('hidden');
  verCamposRutina();
}
$('#rutCancel').addEventListener('click', () => { limpiarFormRutina(); $('#rutBox').open = false; });
function editarRutina(r) {
  const f = $('#rutForm');
  limpiarFormRutina();
  campo('rid').value = r.id; campo('nombre').value = r.nombre; campo('tipo').value = r.tipo; campo('texto').value = r.texto;
  campo('agent').value = r.agent || ''; campo('provider').value = r.provider; campo('routeProfile').value = r.routeProfile;
  campo('maxDia').value = r.maxDia; campo('activa').checked = r.activa;
  rellenarTras();
  if (r.tras) { campo('trasId').value = r.tras.id; campo('cuando').value = r.tras.cuando; }
  if (r.horario?.modo === 'cada') { campo('modo').value = 'cada'; campo('cadaHoras').value = r.horario.cadaHoras; }
  else if (r.horario) { campo('modo').value = 'diario'; campo('hora').value = r.horario.hora; $$('[name="dia"]', f).forEach((c) => { c.checked = r.horario.dias.includes(Number(c.value)); }); }
  verCamposRutina();
  $('#rutSummary').textContent = `Editar: ${r.nombre}`;
  $('#rutCancel').classList.remove('hidden');
  $('#rutBox').open = true;
  $('#rutBox').scrollIntoView({ behavior: 'smooth', block: 'start' });
}
/** La clave se enseña una sola vez, con los pasos para ponerla en GitHub o en el otro servicio. */
function mostrarClave(r, clave) {
  const url = ganchoUrl(r.id);
  const pasos = r.tipo === 'github'
    ? `<ol><li>En GitHub abre tu repositorio → <b>Settings → Webhooks → Add webhook</b>.</li>
        <li><b>Payload URL</b>: la dirección de abajo. <b>Content type</b>: application/json.</li>
        <li><b>Secret</b>: la clave de abajo.</li>
        <li>En eventos elige <b>Let me select individual events</b> y marca solo <b>Workflow runs</b>.</li></ol>`
    : `<div>Llama con <code>POST</code> a la dirección y la cabecera <code>Authorization: Bearer &lt;clave&gt;</code>. Lo que mandes en el cuerpo le llega al agente como datos.</div>`;
  const box = $('#rutClave');
  box.innerHTML = `<b>🔑 Clave de "${esc(r.nombre)}"</b><div class="muted tiny">Cópiala ahora: no se vuelve a enseñar. Si la pierdes, pide una nueva.</div>
    ${pasos}
    <div>Dirección: <code>${esc(url)}</code> <button class="btn ghost small" data-copiar="${esc(url)}">Copiar</button></div>
    <div>Clave: <code>${esc(clave)}</code> <button class="btn ghost small" data-copiar="${esc(clave)}">Copiar</button></div>
    <div class="muted tiny">GitHub tiene que poder llegar a tu Studio por HTTPS (la misma dirección con la que entras desde fuera).</div>
    <button class="btn small" data-cerrar>Ya la guardé</button>`;
  box.classList.remove('hidden');
  box.scrollIntoView({ behavior: 'smooth', block: 'start' });
}
$('#rutClave').addEventListener('click', async (e) => {
  if (e.target.dataset.cerrar !== undefined) { $('#rutClave').classList.add('hidden'); $('#rutClave').innerHTML = ''; }
  if (e.target.dataset.copiar) avisoBoton(e.target, (await copiarTexto(e.target.dataset.copiar)) ? 'Copiado' : 'No pude copiar');
});
$('#rutForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target;
  const body = {
    id: campo('rid').value || undefined, nombre: campo('nombre').value, tipo: campo('tipo').value, texto: campo('texto').value,
    agent: campo('agent').value || null, provider: campo('provider').value, routeProfile: campo('routeProfile').value,
    maxDia: Number(campo('maxDia').value), activa: campo('activa').checked,
    horario: campo('tipo').value === 'horario'
      ? (campo('modo').value === 'cada' ? { modo: 'cada', cadaHoras: Number(campo('cadaHoras').value) }
        : { modo: 'diario', hora: campo('hora').value, dias: $$('[name="dia"]:checked', f).map((c) => Number(c.value)) })
      : null,
    tras: campo('tipo').value === 'cadena' ? { id: campo('trasId').value, cuando: campo('cuando').value } : null,
  };
  try {
    const r = await api('/rutinas', { method: 'POST', body });
    limpiarFormRutina();
    $('#rutBox').open = false;
    rutMsg('', true);
    await cargarRutinas();
    if (r.clave) mostrarClave(r.rutina, r.clave);
  } catch (err) { rutMsg(err.message, false); }
});
$('#rutList').addEventListener('click', async (e) => {
  const btn = e.target.closest('button');
  if (!btn) return;
  if (btn.dataset.copiar) return avisoBoton(btn, (await copiarTexto(btn.dataset.copiar)) ? 'Copiado' : 'No pude copiar');
  const r = rutinasData.rutinas.find((x) => x.id === btn.closest('[data-id]')?.dataset.id);
  if (!r) return;
  try {
    if (btn.dataset.r === 'editar') return editarRutina(r);
    if (btn.dataset.r === 'ejecutar') { await api(`/rutinas/${r.id}/ejecutar`, { method: 'POST' }); avisoBoton(btn, 'En cola ✓'); }
    if (btn.dataset.r === 'activa') await api('/rutinas', { method: 'POST', body: { ...r, activa: !r.activa } });
    if (btn.dataset.r === 'clave') {
      if (!confirm('La clave anterior dejará de funcionar. Tendrás que poner la nueva en GitHub o en el otro servicio. ¿Seguir?')) return;
      mostrarClave(r, (await api(`/rutinas/${r.id}/clave`, { method: 'POST' })).clave);
    }
    if (btn.dataset.r === 'borrar') {
      if (!confirm(`¿Borrar la rutina "${r.nombre}"?`)) return;
      await api(`/rutinas/${r.id}`, { method: 'DELETE' });
    }
    await cargarRutinas();
  } catch (err) { alert(err.message); }
});
$('#rutPausa').addEventListener('change', async (e) => {
  try { await api('/rutinas/ajustes', { method: 'POST', body: { pausadas: e.target.checked } }); } catch (err) { alert(err.message); }
  cargarRutinas();
});
$('#rutZona').addEventListener('change', async (e) => {
  try { await api('/rutinas/ajustes', { method: 'POST', body: { zona: e.target.value.trim() } }); } catch (err) { alert(err.message); }
  cargarRutinas();
});
verCamposRutina();
// Mientras miras la pestaña, se refresca sola (contadores y "última vez").
setInterval(() => { if (!$('#tab-rutinas').classList.contains('hidden') && !document.hidden && !$('#rutBox').open) cargarRutinas(); }, 30_000);

/* ---------------- Avisos por Telegram ---------------- */
function tgMsg(text, ok) { const el = $('#tgMsg'); el.textContent = text; el.className = `tiny ${ok ? 'ok' : 'bad'}`; }
async function loadSettings() {
  const st = await api('/settings').catch(() => null);
  if (!st) return;
  $('#tgState').textContent = st.telegramConfigured ? 'activo' : 'sin configurar';
  $('#tgState').classList.toggle('ok', st.telegramConfigured);
  $('#tgToken').placeholder = st.telegramToken || 'Token del bot (123456:ABC…)';
  $('#tgMode').value = st.notifyOn;
  $('#askBefore').checked = st.askBefore !== false;
  $('#tgAprobar').checked = st.telegramAprobar !== false;
  $('#tgTareas').checked = st.telegramTareas === true;
}
$('#tgTareas').addEventListener('change', async (e) => {
  try {
    await api('/settings', { method: 'POST', body: { telegramTareas: e.target.checked } });
    tgMsg(e.target.checked ? 'Listo: escribe /tarea y lo que quieras a tu bot. /estado te dice cómo va.' : 'Ya no se aceptan tareas desde Telegram.', true);
  } catch (err) { tgMsg(err.message, false); e.target.checked = !e.target.checked; }
});
$('#tgAprobar').addEventListener('change', async (e) => {
  try { await api('/settings', { method: 'POST', body: { telegramAprobar: e.target.checked } }); tgMsg(e.target.checked ? 'Podrás contestar desde Telegram.' : 'Los avisos llegan sin botones: contestas en Studio.', true); }
  catch (err) { tgMsg(err.message); e.target.checked = !e.target.checked; }
});
$('#askBefore').addEventListener('change', async (e) => {
  try { await api('/settings', { method: 'POST', body: { askBefore: e.target.checked } }); addNote(e.target.checked ? '🛑 Modo "pregúntame antes" activado: se aplica desde la próxima tarea.' : '⚠ Modo "pregúntame antes" apagado: la IA ejecutará todo sin preguntar.'); }
  catch (err) { alert(err.message); e.target.checked = !e.target.checked; }
});
$('#tgSave').addEventListener('click', async () => {
  try { await api('/settings', { method: 'POST', body: { telegramToken: $('#tgToken').value.trim() } }); $('#tgToken').value = ''; tgMsg('Token guardado. Ahora escríbele "hola" a tu bot y pulsa Detectar.', true); loadSettings(); }
  catch (err) { tgMsg(err.message); }
});
$('#tgDetect').addEventListener('click', async () => {
  try { const r = await api('/telegram/detect', { method: 'POST' }); tgMsg(`Chat detectado${r.name ? `: ${r.name}` : ''}. Pulsa Enviar prueba.`, true); loadSettings(); }
  catch (err) { tgMsg(err.message); }
});
$('#tgTest').addEventListener('click', async () => {
  try { await api('/telegram/test', { method: 'POST' }); tgMsg('Mensaje enviado. Mira tu Telegram.', true); }
  catch (err) { tgMsg(err.message); }
});
$('#tgMode').addEventListener('change', async (e) => {
  try { await api('/settings', { method: 'POST', body: { notifyOn: e.target.value } }); tgMsg('Guardado.', true); } catch (err) { tgMsg(err.message); }
});

/* ---------------- Archivos (galería) ---------------- */
let currentDir = store.get('filesDir') || '';
const kb = (n) => (n > 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
async function loadFiles(dir = '') {
  let data;
  try { data = await api(`/files?path=${encodeURIComponent(dir || '.')}`); }
  catch { if (dir) return loadFiles(''); return; }
  if (!data.entries) return;
  currentDir = data.dir; store.set('filesDir', currentDir);
  const parts = currentDir ? currentDir.split('/') : [];
  $('#crumbs').innerHTML = `<button data-dir="">workspace</button>` + parts.map((p, i) =>
    `<span>/</span><button data-dir="${esc(parts.slice(0, i + 1).join('/'))}">${esc(p)}</button>`).join('');
  const rel = (n) => (currentDir ? `${currentDir}/${n}` : n);
  $('#fileGrid').innerHTML = data.entries.map((f) => {
    if (f.dir) return `<div class="fcard" data-dir="${esc(rel(f.name))}"><div class="thumb">📁</div><div class="fname">${esc(f.name)}</div></div>`;
    const img = IMG_RE.test(f.name);
    const small = img && /_(micro|small)\./i.test(f.name);
    return `<div class="fcard" data-open="${esc(rel(f.name))}">
      <div class="thumb ${small ? 'small' : ''}">${img ? `<img loading="lazy" src="${fileUrl(rel(f.name))}" alt="">` : '📄'}</div>
      <div class="fname" title="${esc(f.name)}">${esc(f.name)}</div>
      <div class="fmeta"><span>${kb(f.size)}</span><a href="${fileUrl(rel(f.name), 1)}" download title="Descargar">⬇</a></div></div>`;
  }).join('') || '<p class="file-empty">Carpeta vacía.</p>';
}
$('#crumbs').addEventListener('click', (e) => { if (e.target.dataset.dir !== undefined) loadFiles(e.target.dataset.dir); });
$('#fileGrid').addEventListener('click', (e) => {
  if (e.target.closest('a')) return; // descarga
  const card = e.target.closest('.fcard');
  if (!card) return;
  if (card.dataset.dir !== undefined) loadFiles(card.dataset.dir);
  else window.open(fileUrl(card.dataset.open), '_blank');
});
$('#filesReload').addEventListener('click', () => loadFiles(currentDir));

/* ---------------- Ruta del modelo ---------------- */
$('#routeSelect').addEventListener('change', (e) => {
  routeProfile = e.target.value === 'freellmapi' ? 'freellmapi' : 'native';
  store.set('routeProfile', routeProfile);
  addNote(`Ruta seleccionada: ${routeProfile === 'freellmapi' ? 'FreeLLMAPI' : 'proveedor nativo'}.`);
});

/* ---------------- Cerebro: Codex o Claude ---------------- */
$('#brainBtn').addEventListener('click', () => {
  provider = provider === 'codex' ? 'claude' : 'codex';
  store.set('provider', provider);
  renderBrain();
  if (provider === 'claude' && statusInfo && !statusInfo.claudeOk) {
    addNote(statusInfo.claude === 'no instalado'
      ? '⚠ Claude Code no está instalado en el servidor (o pon su ruta en CLAUDE_BIN). Mientras, usa Codex.'
      : '⚠ Claude Code aún no tiene sesión para Studio. En la Terminal escribe: npm run claude-login');
  } else addNote(`🧠 Ahora trabaja ${provider === 'claude' ? 'Claude Code' : 'Codex'}. Al cambiar de cerebro empieza una conversación nueva con él dentro de este chat.`);
});

/* ---------------- Deshacer (fotos del workspace) ---------------- */
const ST = { A: 'nuevo', M: 'cambiado', D: 'borrado', R: 'renombrado' };
function archivoHTML(m, f, i) {
  const num = !('mas' in f) ? '' : f.mas === null ? '<span class="f-num muted">binario</span>'
    : `<span class="f-num"><span class="mas">+${f.mas}</span> <span class="menos">−${f.menos}</span></span>`;
  const acciones = !m.hash ? '' : f.undone ? '<span class="muted tiny">deshecho</span>'
    : `<button class="btn ghost small" data-f="ver" type="button">Ver</button>${m.undone ? '' : '<button class="btn ghost small" data-f="deshacer" type="button" title="Deshacer solo este archivo">↶</button>'}`;
  return `<li data-i="${i}" class="${f.undone ? 'f-undone' : ''}"><span class="st-${esc(f.status)}">${ST[f.status] || esc(f.status)}</span>
    <span class="f-ruta">${esc(f.path)}</span>${num}${acciones}</li>`;
}
/** Enseña lo que cambió en un archivo, con las líneas añadidas en verde y las quitadas en rojo. */
async function verDiff(hash, ruta) {
  const dlg = $('#diffDlg');
  $('#diffTitle').textContent = ruta;
  $('#diffInfo').textContent = 'Cargando…';
  $('#diffBody').textContent = '';
  if (!dlg.open) dlg.showModal();
  try {
    const d = await api(`/diff?hash=${encodeURIComponent(hash)}&path=${encodeURIComponent(ruta)}`);
    $('#diffInfo').textContent = d.binario ? 'Archivo binario: no se puede enseñar el texto.' : `${ST[d.status] || d.status} · +${d.mas ?? 0} −${d.menos ?? 0}`;
    $('#diffBody').innerHTML = d.diff.split('\n').map((l) => {
      const c = l.startsWith('+++') || l.startsWith('---') || /^(diff|index|new file|deleted file|similarity|rename) /.test(l) ? 'd-meta'
        : l.startsWith('@@') ? 'd-hunk' : l.startsWith('+') ? 'd-add' : l.startsWith('-') ? 'd-del' : '';
      return c ? `<span class="${c}">${esc(l) || ' '}</span>` : `${esc(l)}\n`;
    }).join('');
  } catch (err) { $('#diffInfo').textContent = err.message; }
}
$('#diffClose').addEventListener('click', () => $('#diffDlg').close());
function addSnapshot(m) {
  clearEmpty();
  const el = document.createElement('div');
  el.className = `snap ${m.undone ? 'undone' : ''}`;
  const n = m.files?.length || 0;
  const nested = (m.nested || []).length
    ? `<div class="muted tiny">⚠ Deshacer no revierte lo que cambie dentro de estos proyectos con su propio git: ${m.nested.map(esc).join(', ')}. Usa git dentro de cada uno.</div>` : '';
  el.innerHTML = `<div class="row"><span>📸 Esta tarea cambió <b>${n}</b> archivo${n === 1 ? '' : 's'}</span>
    ${!m.hash ? '' : m.undone ? '<b>↶ Deshecho</b>' : '<button class="btn small undo">↶ Deshacer</button>'}</div>${nested}
    <details><summary class="muted tiny">Ver archivos</summary><ul>${(m.files || []).map((f, i) => archivoHTML(m, f, i)).join('')}</ul></details>`;
  el.querySelector('ul')?.addEventListener('click', async (e) => {
    const btn = e.target.closest('button');
    const f = m.files?.[Number(btn?.closest('li')?.dataset.i)];
    if (!f) return;
    if (btn.dataset.f === 'ver') return verDiff(m.hash, f.path);
    if (btn.dataset.f === 'deshacer') {
      const que = f.status === 'A' ? 'Se borra porque lo creó esta tarea.' : 'Vuelve a como estaba antes de la tarea.';
      if (!confirm(`¿Deshacer solo ${f.path}? ${que}`)) return;
      btn.disabled = true;
      try {
        await api('/undo-file', { method: 'POST', body: { chatId, hash: m.hash, path: f.path } });
        f.undone = true;
        btn.closest('li').outerHTML = archivoHTML(m, f, Number(btn.closest('li').dataset.i));
      } catch (err) { alert(err.message); btn.disabled = false; }
    }
  });
  el.querySelector('.undo')?.addEventListener('click', async (e) => {
    if (!confirm(`¿Deshacer los cambios de esta tarea? Se restauran ${n} archivo(s) a como estaban antes.`)) return;
    e.target.disabled = true;
    try {
      await api('/undo', { method: 'POST', body: { chatId, hash: m.hash } });
      el.classList.add('undone');
      e.target.outerHTML = '<b>↶ Deshecho</b>';
    } catch (err) { alert(err.message); e.target.disabled = false; }
  });
  box.appendChild(el); scroll();
}

/* ---------------- App instalable (PWA) ---------------- */
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});

/* ---------------- Avisos en el móvil (Web Push) y lectura automática ---------------- */
function pushMsg(t, ok) { const el = $('#pushMsg'); el.textContent = t; el.className = `tiny ${ok ? 'ok' : 'bad'}`; }
const b64ToBytes = (b64) => {
  const s = atob((b64 + '='.repeat((4 - (b64.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(s, (c) => c.charCodeAt(0));
};
async function refreshPushState() {
  let on = false;
  try {
    const reg = await navigator.serviceWorker?.getRegistration();
    on = Boolean(await reg?.pushManager?.getSubscription()) && Notification.permission === 'granted';
  } catch { /* sin soporte */ }
  $('#pushState').textContent = on ? 'activos' : 'apagados';
  $('#pushState').classList.toggle('ok', on);
  $('#pushOn').textContent = on ? '🔕 Desactivar avisos en este móvil' : '🔔 Activar avisos en este móvil';
  return on;
}
$('#pushOn').addEventListener('click', async () => {
  try {
    if (!('serviceWorker' in navigator) || !('PushManager' in window)) throw new Error('Este navegador no admite avisos. Usa Chrome y la app instalada.');
    const reg = await navigator.serviceWorker.ready;
    const existing = await reg.pushManager.getSubscription();
    if (existing && Notification.permission === 'granted') {
      await api('/push/unsubscribe', { method: 'POST', body: { endpoint: existing.endpoint } });
      await existing.unsubscribe();
      pushMsg('Avisos desactivados en este móvil.', true);
      return refreshPushState();
    }
    const perm = await Notification.requestPermission();
    if (perm !== 'granted') throw new Error('No diste permiso. Actívalo en Ajustes del móvil → Apps → Chrome/Studio → Notificaciones.');
    const { key } = await api('/push/key');
    const sub = existing || await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(key) });
    await api('/push/subscribe', { method: 'POST', body: sub.toJSON() });
    pushMsg('Avisos activados. Pulsa "Enviar aviso de prueba".', true);
    refreshPushState();
  } catch (err) { pushMsg(err.message); }
});
$('#pushTest').addEventListener('click', async () => {
  try { await api('/push/test', { method: 'POST' }); pushMsg('Aviso enviado. Mira tus notificaciones.', true); }
  catch (err) { pushMsg(err.message); }
});
$('#autoRead').checked = autoRead;
$('#autoRead').addEventListener('change', (e) => {
  autoRead = e.target.checked; store.set('autoRead', autoRead ? '1' : null);
  if (autoRead) speak('Listo. Leeré las respuestas en voz alta.', true);
});
// Al tocar una notificación: abrir ese chat.
navigator.serviceWorker?.addEventListener('message', (e) => {
  if (e.data?.type === 'open') {
    const id = new URL(e.data.url, location.origin).searchParams.get('chat');
    if (id) { openChat(id); $('.bottomnav [data-view="chat"]').click(); }
  }
});

/* ---------------- Terminal ---------------- */
let term; let fit; let tws;
function fitTerm() {
  if (!fit || !$('#terminal').offsetParent) return;
  try { fit.fit(); } catch { return; }
  if (tws?.readyState === 1) tws.send(JSON.stringify({ type: 'resize', cols: term.cols, rows: term.rows }));
}
function startTerminal() {
  term = new Terminal({ cursorBlink: true, fontSize: 13, fontFamily: 'ui-monospace, Menlo, monospace', theme: { background: '#0a0d11' }, scrollback: 5000 });
  fit = new FitAddon.FitAddon();
  term.loadAddon(fit);
  term.open($('#terminal'));
  term.onData((d) => tws?.readyState === 1 && tws.send(JSON.stringify({ type: 'input', data: d })));
  const connect = () => {
    tws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws/terminal?id=main`);
    tws.onopen = () => { term.reset(); fitTerm(); };
    tws.onmessage = (e) => term.write(e.data);
    tws.onclose = () => setTimeout(connect, 2000);
  };
  connect();
  new ResizeObserver(fitTerm).observe($('#terminal'));
  $('#termFit').addEventListener('click', fitTerm);
  // Copiar y pegar (en el móvil la terminal no deja seleccionar con el dedo)
  $('#termCopy').addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    if (term.hasSelection()) {
      avisoBoton(btn, await copiarTexto(term.getSelection()) ? '✓ Copiado' : '✘ No se pudo');
      term.clearSelection();
      return;
    }
    $('#termText').value = textoTerminal();
    $('#termTextDlg').showModal();
    const t = $('#termText'); t.scrollTop = t.scrollHeight;
  });
  $('#termTextCopy').addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    const t = $('#termText');
    const elegido = t.value.slice(t.selectionStart, t.selectionEnd);
    avisoBoton(btn, await copiarTexto(elegido || t.value) ? '✓ Copiado' : '✘ No se pudo');
  });
  $('#termTextClose').addEventListener('click', () => { $('#termTextDlg').close(); term.focus(); });
  $('#termPaste').addEventListener('click', async () => {
    let texto = '';
    try { texto = await navigator.clipboard.readText(); } catch { /* sin permiso o sin HTTPS */ }
    if (!texto) texto = prompt('Pega aquí el texto para la terminal:') || '';
    if (texto && tws?.readyState === 1) tws.send(JSON.stringify({ type: 'input', data: texto }));
    term.focus();
  });
  // Teclas especiales para el móvil
  $$('[data-key]').forEach((b) => b.addEventListener('click', () => {
    const seq = JSON.parse(`"${b.dataset.key}"`);
    if (tws?.readyState === 1) tws.send(JSON.stringify({ type: 'input', data: seq }));
    term.focus();
  }));
}

/** Las últimas líneas de la terminal como texto (sin las líneas vacías del final). */
function textoTerminal(max = 400) {
  const b = term.buffer.active;
  const lineas = [];
  for (let i = Math.max(0, b.length - max); i < b.length; i++) lineas.push(b.getLine(i)?.translateToString(true) ?? '');
  while (lineas.length && !lineas[lineas.length - 1].trim()) lineas.pop();
  return lineas.join('\n');
}
/** Copia al portapapeles. Sin HTTPS el navegador no da permiso: se usa el método antiguo. */
async function copiarTexto(texto) {
  if (!texto) return false;
  try { await navigator.clipboard.writeText(texto); return true; } catch { /* se prueba el antiguo */ }
  const ta = document.createElement('textarea');
  ta.value = texto; ta.setAttribute('readonly', ''); ta.style.position = 'fixed'; ta.style.opacity = '0';
  (document.querySelector('dialog[open]') || document.body).append(ta);
  ta.select();
  let ok = false;
  try { ok = document.execCommand('copy'); } catch { /* nada */ }
  ta.remove();
  return ok;
}
function avisoBoton(btn, texto) {
  const antes = btn.dataset.texto || btn.textContent;
  btn.dataset.texto = antes; btn.textContent = texto;
  clearTimeout(btn._aviso); btn._aviso = setTimeout(() => { btn.textContent = antes; }, 1600);
}

/* ---------------- Inicio ---------------- */
async function loadStatus() {
  const st = await api('/status').catch(() => null);
  const el = $('#status');
  if (!st) return;
  statusInfo = st;
  el.textContent = `Codex ${st.codexOk ? '✔' : '✘'} · Claude ${st.claudeOk ? '✔' : '✘'} · Gateway ${st.gatewayConfigured ? (st.gatewayOk ? '✔' : '✘') : '—'}`;
  el.title = `Codex: ${st.codex}\nClaude: ${st.claude}\nDirectorio: ${st.workspace}\nPermisos: ${st.sandbox}`;
  el.className = `status ${st.codexOk || st.claudeOk ? 'ok' : 'bad'}`;
  renderBrain();
}
let started = false;
async function start() {
  $('#login').classList.add('hidden');
  $('#app').classList.remove('hidden');
  if (started) return;
  started = true;
  renderBrain();
  await loadLibrary();
  const fromUrl = new URLSearchParams(location.search).get('chat');
  if (fromUrl) { chatId = fromUrl; history.replaceState(null, '', '/'); }
  if (chatId) await openChat(chatId);
  connectChat(); startTerminal(); loadStatus(); refreshPushState();
}
fetch('/api/me').then((r) => r.json()).then((m) => (m.authed ? start() : showLogin()));
