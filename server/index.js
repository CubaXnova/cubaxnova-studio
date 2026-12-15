// CubaXnova Studio — servidor principal.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import express from 'express';
import { WebSocketServer } from 'ws';
import { config, ROOT } from './config.js';
import { login, logout, requireAuth, isAuthed } from './auth.js';
import * as lib from './library.js';
import { sendMessage, listChats, loadChat, deleteChat, codexEnv, addChatEntry, markUndone } from './codex.js';
import { claudeBin, claudeEnv } from './claude.js';
import * as snaps from './snapshots.js';
import { attachTerminal } from './terminal.js';
import crypto from 'node:crypto';
import * as notify from './notify.js';
import * as permisos from './permisos.js';
import * as preguntas from './preguntas.js';
import { nuevoSeguimiento } from './agentes.js';
import * as bot from './telegram-bot.js';
import * as rutinas from './rutinas.js';
import * as memoria from './memoria.js';
import * as plantillas from './plantillas.js';
import { buscarChats } from './buscar.js';

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 'loopback');
// /gancho/ necesita el cuerpo tal cual llega para comprobar la firma de GitHub: ahí no se interpreta el JSON.
const leerJson = express.json({ limit: '1mb' });
app.use((req, res, next) => (req.path.startsWith('/gancho/') ? next() : leerJson(req, res, next)));
app.use((req, res, next) => {
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  // CSP: la página solo carga código e imágenes de Studio. Así, aunque la IA escriba una imagen con una URL externa
  // (por ejemplo por instrucciones escondidas en una web o una skill), el navegador no la pide y no se filtran datos.
  const host = String(req.headers.host || '').replace(/[^\w.:\[\]-]/g, '');
  res.setHeader('Content-Security-Policy', [
    "default-src 'self'", "script-src 'self'", "style-src 'self' 'unsafe-inline'", "img-src 'self' data: blob:",
    "media-src 'self' blob:", `connect-src 'self'${host ? ` ws://${host} wss://${host}` : ''}`,
    "object-src 'none'", "base-uri 'none'", "form-action 'self'", "frame-ancestors 'none'",
  ].join('; '));
  next();
});

app.use(express.static(path.join(ROOT, 'public')));
const vendor = (p) => express.static(path.join(ROOT, 'node_modules', p));
app.use('/vendor/xterm', vendor('@xterm/xterm'));
app.use('/vendor/xterm-fit', vendor('@xterm/addon-fit'));
app.use('/vendor/marked', vendor('marked'));
app.use('/vendor/dompurify', vendor('dompurify'));

// El guardia del modo "pregúntame antes" pregunta aquí. Solo desde el propio servidor, sin pasar por nginx,
// y con el pase secreto de data/guardia.pase. La respuesta tarda lo que tardes tú en contestar (máx. 15 min).
app.post('/interno/permiso', express.json({ limit: '16kb' }), async (req, res) => {
  const local = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress);
  if (!local || req.headers['x-forwarded-for'] || !permisos.paseValido(req.headers['x-studio-pase'])) {
    return res.status(403).json({ ok: false });
  }
  let cerrado = false;
  res.on('close', () => { cerrado = true; });
  const ok = await permisos.pedir({ cmd: req.body?.cmd, cwd: req.body?.cwd, chatId: job?.chatId || null });
  if (!cerrado) res.json({ ok });
});

// Rutinas por webhook o por el CI de GitHub: el servicio de fuera llama aquí con la clave de la rutina
// (GitHub firma el cuerpo con ella). No usa tu sesión, así que va fuera de /api. Nunca ejecuta nada por sí sola:
// solo mete la tarea en la cola, con sus límites y con "pregúntame antes" siempre activo.
const ganchoFallos = new Map(); // ip -> { n, hasta }
app.post('/gancho/:id', express.raw({ type: () => true, limit: '256kb' }), (req, res) => {
  const ip = req.ip || 'x';
  const f = ganchoFallos.get(ip);
  if (f && f.hasta > Date.now() && f.n >= 20) return res.status(429).json({ ok: false });
  const r = rutinas.verificarGancho(req.params.id, {
    cuerpo: req.body, firma: req.headers['x-hub-signature-256'], autorizacion: req.headers.authorization,
  });
  if (!r) {
    const g = f && f.hasta > Date.now() ? f : { n: 0, hasta: Date.now() + 10 * 60_000 };
    g.n += 1;
    ganchoFallos.set(ip, g);
    if (ganchoFallos.size > 1000) ganchoFallos.clear();
    return res.status(401).json({ ok: false });
  }
  if (r.tipo === 'github') {
    let datos;
    try { datos = JSON.parse(Buffer.isBuffer(req.body) ? req.body.toString('utf8') : '{}'); } catch { return res.status(400).json({ ok: false }); }
    const g = rutinas.datosGithub(String(req.headers['x-github-event'] || ''), datos);
    if (g.ping) return res.json({ ok: true, pong: true });
    if (!g.disparar) return res.status(202).json({ ok: true, encolada: false, motivo: g.motivo });
    if (rutinas.repetidoGithub(r.id, g.sha)) return res.status(202).json({ ok: true, encolada: false, motivo: 'ya lanzada para ese commit' });
    const d = rutinas.disparar(r.id, 'github', g.extra);
    return res.status(202).json({ ok: true, encolada: d.ok, motivo: d.motivo });
  }
  const d = rutinas.disparar(r.id, 'webhook', rutinas.datosWebhook(req.body));
  return res.status(202).json({ ok: true, encolada: d.ok, motivo: d.motivo });
});

app.post('/api/login', login);
app.post('/api/logout', logout);
app.get('/api/me', (req, res) => res.json({ authed: isAuthed(req) }));

const api = express.Router();
api.use(requireAuth);
const wrap = (fn) => async (req, res) => {
  try { res.json(await fn(req, res)); } catch (e) { res.status(400).json({ error: e.message }); }
};

api.get('/library', wrap(() => ({ agents: lib.listAgents(), skills: lib.listSkills() })));
api.post('/agents', wrap((req) => ({ id: lib.saveAgent(req.body) })));
api.post('/skills', wrap((req) => ({ id: lib.saveSkill(req.body) })));
for (const kind of ['agent', 'skill']) {
  api.post(`/${kind}s/:id/toggle`, wrap((req) => ({ enabled: lib.toggle(kind, req.params.id, req.body?.enabled) })));
  api.delete(`/${kind}s/:id`, wrap((req) => { lib.remove(kind, req.params.id); return { ok: true }; }));
}
api.post('/skills/import', wrap(async (req) => ({ imported: await lib.importSkills(req.body?.repo, req.body?.path) })));
api.post('/agents/import', wrap(async (req) => ({ imported: await lib.importAgents(req.body?.repo, req.body?.path) })));
api.get('/teams', wrap(() => lib.listTeams()));
api.post('/teams/:id/install', wrap((req) => lib.installTeam(req.params.id)));
api.get('/chats', wrap(() => listChats()));
api.get('/chats/:id', (req, res) => {
  const c = loadChat(req.params.id);
  return c ? res.json(c) : res.status(404).json({ error: 'No existe' });
});
api.delete('/chats/:id', wrap((req) => { deleteChat(req.params.id); return { ok: true }; }));
// Ver archivos del directorio de trabajo (imágenes, código...). Solo dentro del workspace.
const MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml',
  pdf: 'application/pdf', mp4: 'video/mp4', webm: 'video/webm', mp3: 'audio/mpeg', wav: 'audio/wav' };
api.get('/files', (req, res) => {
  try {
    let p = decodeURIComponent(String(req.query.path || '')).replace(/^file:\/\//, '').split('#')[0];
    const base = fs.realpathSync(config.workspaceDir);
    const full = fs.realpathSync(path.resolve(base, p));
    if (full !== base && !full.startsWith(base + path.sep)) return res.status(403).json({ error: 'Solo se pueden ver archivos del directorio de trabajo' });
    const st = fs.statSync(full);
    if (st.isDirectory()) {
      const entries = fs.readdirSync(full, { withFileTypes: true })
        .filter((e) => !e.name.startsWith('.'))
        .map((e) => {
          let size = 0; let mtime = 0;
          try { const s2 = fs.statSync(path.join(full, e.name)); size = s2.size; mtime = s2.mtimeMs; } catch { /* enlace roto */ }
          return { name: e.name, dir: e.isDirectory(), size, mtime };
        })
        .sort((a, b) => (b.dir - a.dir) || a.name.localeCompare(b.name));
      return res.json({ dir: path.relative(base, full), entries });
    }
    const ext = path.extname(full).slice(1).toLowerCase();
    res.setHeader('Content-Type', MIME[ext] || (st.size < 2_000_000 ? 'text/plain; charset=utf-8' : 'application/octet-stream'));
    // Los SVG pueden llevar scripts: se sirven sin permiso para ejecutar nada.
    res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; media-src 'self'");
    res.setHeader('Cache-Control', 'no-store');
    if (req.query.download) res.setHeader('Content-Disposition', `attachment; filename="${path.basename(full).replace(/[^\w.\-]/g, '_')}"`);
    fs.createReadStream(full).pipe(res);
  } catch {
    res.status(404).json({ error: 'No encontrado' });
  }
});

// Subir archivos desde el móvil/PC al workspace (carpeta subidas/). Máx. 25 MB por archivo.
api.post('/upload', express.raw({ type: () => true, limit: '25mb' }), wrap((req) => {
  const raw = decodeURIComponent(String(req.headers['x-filename'] || 'archivo'));
  const ext = path.extname(raw).toLowerCase().replace(/[^.a-z0-9]/g, '').slice(0, 8);
  const base = path.basename(raw, path.extname(raw)).normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\w-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 50) || 'archivo';
  const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
  const name = `${stamp}-${crypto.randomBytes(2).toString('hex')}-${base}${ext}`;
  if (!Buffer.isBuffer(req.body) || !req.body.length) throw new Error('Archivo vacío');
  const dir = path.join(config.workspaceDir, 'subidas');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, name), req.body);
  return { path: `subidas/${name}`, size: req.body.length };
}));

// Ajustes y avisos por Telegram
api.get('/settings', wrap(() => notify.publicSettings()));
api.post('/settings', wrap((req) => {
  const b = req.body || {};
  if (typeof b.askBefore === 'boolean') notify.saveSettings({ askBefore: b.askBefore });
  if (b.telegramToken) notify.setToken(b.telegramToken);
  if (b.notifyOn && ['all', 'errors', 'off'].includes(b.notifyOn)) notify.saveSettings({ notifyOn: b.notifyOn });
  if (typeof b.telegramAprobar === 'boolean') notify.saveSettings({ telegramAprobar: b.telegramAprobar });
  // Al activar las tareas desde Telegram se apunta la hora: lo que escribiste antes al bot no arranca nada.
  if (typeof b.telegramTareas === 'boolean') notify.saveSettings({ telegramTareas: b.telegramTareas, ...(b.telegramTareas ? { telegramTareasDesde: Date.now() } : {}) });
  if (b.clearTelegram) notify.saveSettings({ telegramToken: '', telegramChatId: '' });
  return notify.publicSettings();
}));
// Rutinas: tareas que arrancan solas (ver rutinas.js).
api.get('/rutinas', wrap(() => ({ rutinas: rutinas.lista(), ...rutinas.ajustes(), maxTotal: rutinas.MAX_DIA_TOTAL })));
api.post('/rutinas', wrap((req) => rutinas.guardarRutina(req.body)));
api.post('/rutinas/ajustes', wrap((req) => rutinas.guardarAjustes(req.body)));
api.delete('/rutinas/:id', wrap((req) => { rutinas.borrar(req.params.id); return { ok: true }; }));
api.post('/rutinas/:id/ejecutar', wrap((req) => {
  const d = rutinas.disparar(req.params.id, 'mano');
  if (!d.ok) throw new Error(`No arrancó: ${d.motivo}`);
  return d;
}));
api.post('/rutinas/:id/clave', wrap((req) => ({ clave: rutinas.nuevaClave(req.params.id) })));
api.get('/push/key', wrap(() => ({ key: notify.pushPublicKey() })));
api.post('/push/subscribe', wrap((req) => ({ devices: notify.addPushSubscription(req.body) })));
api.post('/push/unsubscribe', wrap((req) => { notify.removePushSubscription(String(req.body?.endpoint || '')); return { ok: true }; }));
api.post('/push/test', wrap(async () => {
  const n = await notify.sendPush({ title: '👋 CubaXnova Studio', body: 'Los avisos en este móvil funcionan.' });
  if (!n) throw new Error('No hay ningún móvil suscrito o no se pudo enviar.');
  return { sent: n };
}));
// Detectar el chat usa getUpdates igual que el bot de aprobaciones: se le pausa un momento para no chocar.
api.post('/telegram/detect', wrap(async () => { bot.pausar(); return notify.detectChat(); }));
api.post('/telegram/test', wrap(async () => { await notify.sendTelegram('👋 Hola desde CubaXnova Studio. Los avisos funcionan.'); return { ok: true }; }));

const cmdOut = (bin, args, env) => new Promise((resolve) => {
  if (!bin) return resolve(null);
  const p = spawn(bin, args, { env });
  let out = '';
  p.stdout.on('data', (d) => { out += d; });
  p.stderr.on('data', (d) => { out += d; });
  p.on('error', () => resolve(null));
  p.on('close', () => resolve(out.trim()));
  setTimeout(() => { try { p.kill(); } catch { /* */ } }, 15000);
});
api.get('/status', wrap(async () => {
  const codexBinPath = config.codexBin || path.join(ROOT, 'node_modules', '.bin', 'codex');
  const [codex, claude, gateway] = await Promise.all([
    cmdOut(codexBinPath, ['login', 'status'], codexEnv()),
    cmdOut(claudeBin(), ['auth', 'status', '--json'], claudeEnv()),
    fetch(`${config.freellmapiUrl}/api/ping`, { signal: AbortSignal.timeout(2500) }).then((r) => r.ok).catch(() => false),
  ]);
  let claudeOk = false;
  try { claudeOk = Boolean(JSON.parse(claude).loggedIn); } catch { /* sin json */ }
  return {
    codex: codex ?? 'no instalado',
    codexOk: /logged in/i.test(codex || ''),
    claude: claude === null ? 'no instalado' : claudeOk ? 'con sesión' : 'sin sesión',
    claudeOk,
    workspace: config.workspaceDir,
    sandbox: config.codexSandbox,
    gatewayOk: gateway,
    gatewayConfigured: Boolean(config.freellmapiApiKey),
  };
}));

// Buscar en todos los chats (título y mensajes).
api.get('/buscar', wrap((req) => ({ resultados: buscarChats(req.query.q) })));

// Memoria del proyecto: notas que cada agente lee al empezar.
api.get('/memoria', wrap(() => ({ texto: memoria.leer(), max: memoria.MAX })));
api.post('/memoria', wrap((req) => memoria.guardar(req.body?.texto)));

// Comandos rápidos (/revisar, /explicar…).
api.get('/plantillas', wrap(() => plantillas.todas()));
api.post('/plantillas', wrap((req) => plantillas.guardar(req.body)));
api.post('/plantillas/expandir', wrap((req) => plantillas.expandir(req.body?.texto) || { texto: null }));
api.delete('/plantillas/:id', wrap((req) => { plantillas.borrar(req.params.id); return { ok: true }; }));

// Cambios de una tarea: ver lo que cambió en un archivo y deshacer solo ese archivo.
api.get('/diff', wrap((req) => snaps.diffArchivo(String(req.query.hash || ''), String(req.query.path || ''))));
api.post('/undo-file', wrap(async (req) => {
  if (job) throw new Error('Hay una tarea en marcha. Espera a que termine para deshacer.');
  const { chatId, hash, path: ruta } = req.body || {};
  await snaps.deshacerArchivo(String(hash || ''), String(ruta || ''));
  if (chatId) markUndone(chatId, hash, String(ruta));
  return { ok: true };
}));

// Deshacer los cambios de la última tarea.
api.post('/undo', wrap(async (req) => {
  if (job) throw new Error('Hay una tarea en marcha. Espera a que termine para deshacer.');
  const { chatId, hash } = req.body || {};
  await snaps.undo(hash);
  if (chatId) markUndone(chatId, hash);
  return { ok: true };
}));
app.use('/api', api);

const server = http.createServer(app);
// Las preguntas del modo "pregúntame antes" pueden esperar hasta 15 min (Node corta a los 5 por defecto).
server.requestTimeout = permisos.ESPERA_MS + 60_000;
const wss = new WebSocketServer({ noServer: true, maxPayload: 1 << 20 });

server.on('upgrade', (req, socket, head) => {
  const url = new URL(req.url, 'http://x');
  const origin = req.headers.origin;
  let sameOrigin = true;
  if (origin) { try { sameOrigin = new URL(origin).host === req.headers.host; } catch { sameOrigin = false; } } // "null" u otro valor raro
  // Evita que otra web abra la terminal usando tu cookie.
  if (!isAuthed(req) || !sameOrigin) {
    socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
    return socket.destroy();
  }
  wss.handleUpgrade(req, socket, head, (ws) => {
    if (url.pathname === '/ws/terminal') attachTerminal(ws, url.searchParams.get('id') || 'main');
    else if (url.pathname === '/ws/chat') handleChat(ws);
    else ws.close();
  });
});

// El trabajo de Codex vive en el servidor, NO en la conexión: si el móvil se bloquea o se corta el túnel,
// la tarea sigue y al volver se reengancha. Se ejecuta una tarea a la vez; las demás esperan en la COLA,
// que se guarda en disco y sobrevive a reinicios.
const chatClients = new Set();
let job = null; // { chatId, title, controller, live: [], lastText, error, seguimiento }
const QUEUE_FILE = path.join(config.dataDir, 'queue.json');
let queue = [];
try { queue = JSON.parse(fs.readFileSync(QUEUE_FILE, 'utf8')); } catch { queue = []; }
const saveQueue = () => fs.writeFileSync(QUEUE_FILE, JSON.stringify(queue, null, 1));
// La tarea en marcha sigue en queue.json hasta que termina: si Studio se reinicia a mitad, se retoma al arrancar.
const pending = () => queue.filter((q) => q.id !== job?.id);
const queueView = () => pending().map((q) => ({ id: q.id, chatId: q.chatId || null, text: q.text.slice(0, 120), rutina: q.rutina?.nombre || null, origen: q.origen || null }));

function broadcast(ev) {
  if (job && !['chat', 'queue', 'panel'].includes(ev.type)) ev.chatId = ev.chatId || job.chatId;
  // Guardamos lo que va pasando en el turno actual para enseñarlo a quien se conecte a mitad.
  if (job) {
    if (ev.type === 'message') job.live = [];
    else if (['turn', 'item', 'delegation'].includes(ev.type)) { job.live.push(ev); if (job.live.length > 300) job.live.shift(); }
  }
  const data = JSON.stringify(ev);
  for (const c of chatClients) if (c.readyState === 1) c.send(data);
}
const runningView = () => job ? {
  id: job.id, chatId: job.chatId, title: job.title, provider: job.provider,
  routeProfile: job.routeProfile, model: job.model, startedAt: job.startedAt,
  lastActivityAt: job.lastActivityAt, phase: job.phase,
  cancelling: job.controller.signal.aborted, rutina: job.rutina?.nombre || null, origen: job.origen || null,
} : null;
const broadcastQueue = () => { broadcast({ type: 'queue', items: queueView(), running: runningView() }); broadcastPanel(); };
setInterval(() => { if (job) broadcastQueue(); }, 5000).unref();

// ---------- Panel "En vivo": quién trabaja en qué y qué te necesita ----------
// Las últimas tareas terminadas se guardan en data/recientes.json (las fallidas salen en "Te necesitan" hasta que las marcas como vistas).
const RECIENTES_FILE = path.join(config.dataDir, 'recientes.json');
let recientes = [];
try { recientes = JSON.parse(fs.readFileSync(RECIENTES_FILE, 'utf8')); } catch { recientes = []; }
if (!Array.isArray(recientes)) recientes = [];
const saveRecientes = () => fs.writeFileSync(RECIENTES_FILE, JSON.stringify(recientes.slice(0, 30), null, 1));

function necesitanView() {
  const quien = job?.seguimiento.nombreActivo() || 'La IA';
  return [
    ...permisos.listaPendientes().map((p) => ({ tipo: 'permiso', id: p.id, chatId: p.chatId, agente: quien, texto: p.cmd, detalle: p.cwd, at: p.at })),
    ...preguntas.lista().map((q) => ({ tipo: 'pregunta', id: q.id, chatId: q.chatId, agente: q.name, texto: q.pregunta, at: q.at })),
    ...recientes.filter((r) => r.estado === 'fallo' && !r.visto)
      .map((r) => ({ tipo: 'fallo', id: r.id, chatId: r.chatId, agente: r.agentes?.[0]?.name || '', texto: r.title, detalle: r.error, at: r.endedAt })),
  ].sort((a, b) => a.at - b.at);
}
const panelView = () => ({
  type: 'panel',
  activo: job ? { ...runningView(), agentes: job.seguimiento.vista({ permisoPendiente: permisos.hayPendientes() }) } : null,
  cola: queueView(),
  recientes: recientes.slice(0, 15),
  necesitan: necesitanView(),
});
// Los pasos llegan muy seguidos: el panel se envía como mucho una vez por segundo.
let panelTimer = null;
function broadcastPanel() {
  if (panelTimer) return;
  panelTimer = setTimeout(() => { panelTimer = null; broadcast(panelView()); }, 400);
}

// `rutina` y `origen` solo los pone el servidor (rutinas.js, bot de Telegram): lo que llega del navegador nunca los trae.
function enqueue(msg, rutina = null, origen = null) {
  const files = Array.isArray(msg.files) ? msg.files.slice(0, 10).map(String) : [];
  const provider = msg.provider === 'claude' ? 'claude' : 'codex';
  const routeProfile = msg.routeProfile === 'freellmapi' ? 'freellmapi' : 'native';
  queue.push({ id: crypto.randomUUID(), chatId: msg.chatId || null, text: String(msg.text).trim(), files, agent: msg.agent || null, provider, routeProfile, at: Date.now(), ...(rutina ? { rutina } : {}), ...(origen ? { origen } : {}) });
  saveQueue();
  broadcastQueue();
  runNext();
}

function runNext() {
  if (job || !queue.length) return;
  const next = queue[0];
  // Si una tarea ya se intentó 2 veces y Studio se reinició a mitad las dos, se descarta para no entrar en bucle.
  next.tries = (next.tries || 0) + 1;
  if (next.tries > 2) {
    queue.shift();
    saveQueue();
    broadcast({ type: 'error', chatId: next.chatId || null, text: `Tarea descartada tras 2 reinicios: ${next.text.slice(0, 60)}` });
    broadcastQueue();
    return runNext();
  }
  saveQueue();
  runJob(next);
}

async function runJob(msg) {
  const model = msg.routeProfile === 'freellmapi'
    ? (msg.provider === 'claude' ? config.freellmapiClaudeModel : config.freellmapiCodexModel)
    : (msg.provider === 'claude' ? config.claudeModel : config.codexModel);
  job = { id: msg.id, chatId: msg.chatId || null, title: msg.text.slice(0, 60),
    provider: msg.provider, routeProfile: msg.routeProfile, model: model || 'Predeterminado',
    startedAt: Date.now(), lastActivityAt: Date.now(), phase: 'Preparando archivos',
    controller: new AbortController(), live: [], lastText: '', error: null, seguimiento: nuevoSeguimiento(),
    rutina: msg.rutina || null, origen: msg.origen || null };
  broadcastQueue();
  const emit = (ev) => {
    job.lastActivityAt = Date.now();
    if (ev.type === 'turn') job.phase = ev.name + ' trabajando';
    if (ev.type === 'item') job.phase = ev.item?.phase === 'started' ? 'Ejecutando ' + (ev.item.kind || 'herramienta') : 'Procesando resultado';
    if (ev.type === 'delegation') job.phase = 'Delegando a ' + ev.name;
    if (ev.type === 'chat') {
      job.chatId = ev.chatId; job.title = ev.title || job.title;
      // Se guarda el chat en la cola: si hay que retomar tras un reinicio, sigue en el mismo chat y no crea otro.
      if (msg.chatId !== ev.chatId) { msg.chatId = ev.chatId; saveQueue(); }
    }
    if (ev.type === 'message' && !ev.sub && ev.text) job.lastText = ev.text;
    if (ev.type === 'error') job.error = ev.text;
    job.seguimiento.evento(ev);
    broadcast(ev);
    if (['turn', 'item', 'delegation', 'message'].includes(ev.type)) broadcastPanel();
  };
  // Un agente pregunta: la tarea espera tu respuesta (chat, panel o Telegram).
  const preguntar = (p) => preguntas.pedir({ ...p, chatId: job?.chatId || null });
  try {
    await snaps.before(msg.text);
    if (job.controller.signal.aborted) { emit({ type: 'error', text: 'Detenido' }); return; }
    job.phase = 'Iniciando agente';
    job.lastActivityAt = Date.now();
    // Una rutina o una tarea de Telegram arranca sin que estés delante de Studio: "pregúntame antes" va activo aunque lo tengas apagado.
    permisos.forzarGuardia(Boolean(msg.rutina) || msg.origen === 'telegram');
    const titulo = msg.rutina ? `⏰ ${msg.rutina.nombre}` : msg.origen === 'telegram' ? `📱 ${msg.text.replace(/\s+/g, ' ').slice(0, 50)}` : null;
    await sendMessage({ chatId: msg.chatId, text: msg.text, files: msg.files || [], agentId: msg.agent, provider: msg.provider,
      routeProfile: msg.routeProfile, emit, signal: job.controller.signal, preguntar, title: titulo });
  } catch (e) {
    emit({ type: 'error', text: e.message });
  } finally {
    permisos.forzarGuardia(false);
    const done = job;
    job.phase = 'Guardando cambios';
    job.lastActivityAt = Date.now();
    queue = queue.filter((q) => q.id !== msg.id);
    saveQueue();
    const snap = await snaps.after(msg.text);
    if (snap && done.chatId) {
      const entry = { hash: snap.hash, files: snap.files.slice(0, 200), nested: snap.nested || [] };
      addChatEntry(done.chatId, { role: 'snapshot', ...entry });
      broadcast({ type: 'snapshot', chatId: done.chatId, ...entry });
    }
    done.seguimiento.cerrar(done.error);
    recientes.unshift({
      id: done.id, chatId: done.chatId, title: done.title, provider: done.provider, rutina: done.rutina?.nombre || null, origen: done.origen || null,
      startedAt: done.startedAt, endedAt: Date.now(),
      estado: done.error ? (done.error === 'Detenido' ? 'detenido' : 'fallo') : 'terminado',
      error: done.error && done.error !== 'Detenido' ? String(done.error).slice(0, 400) : null,
      agentes: done.seguimiento.vista().map(({ run, name, parent, task, estado, resultado }) => ({ run, name, parent, task, estado, resultado })),
      visto: !done.error || done.error === 'Detenido',
    });
    recientes = recientes.slice(0, 30);
    try { saveRecientes(); } catch (e) { console.warn('No pude guardar recientes.json:', e.message); }
    job = null;
    broadcast({ type: 'idle', chatId: done.chatId });
    if (done.error !== 'Detenido') {
      notify.notifyTask({ title: done.title, ok: !done.error, text: done.error || done.lastText, queued: pending().length, chatId: done.chatId });
    }
    // Rutinas encadenadas: al terminar una rutina pueden arrancar las que van detrás (entran en la cola).
    if (done.rutina && done.error !== 'Detenido') {
      try { rutinas.alTerminar(done.rutina, { ok: !done.error, respuesta: done.error || done.lastText }); } catch (e) { console.warn('Rutinas en cadena:', e.message); }
    }
    broadcastQueue();
    setTimeout(runNext, 1000);
  }
}

function handleChat(ws) {
  chatClients.add(ws);
  const send = (ev) => { if (ws.readyState === 1) ws.send(JSON.stringify(ev)); };
  send({ type: 'queue', items: queueView(), running: runningView() });
  send(panelView());
  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    if (msg.type === 'stop') { job?.controller.abort(); permisos.cancelarTodos(); preguntas.cancelarTodas(); return; }
    if (msg.type === 'permiso') { permisos.resolver(String(msg.id || ''), msg.ok === true); return; }
    if (msg.type === 'pregunta') { preguntas.responder(String(msg.id || ''), String(msg.respuesta || '')); return; }
    if (msg.type === 'visto') {
      const r = recientes.find((x) => x.id === msg.id);
      if (r && !r.visto) { r.visto = true; try { saveRecientes(); } catch { /* */ } broadcastPanel(); }
      return;
    }
    if (msg.type === 'unqueue') { queue = queue.filter((q) => q.id !== msg.id || q.id === job?.id); saveQueue(); broadcastQueue(); return; }
    if (msg.type === 'attach') {
      // Al (re)conectar: si hay una tarea en marcha en este chat, se reenvía su estado.
      if (job && job.chatId && job.chatId === msg.chatId) {
        send({ type: 'running', chatId: job.chatId });
        for (const ev of job.live) send(ev);
      } else send({ type: 'idle', chatId: msg.chatId || null, quiet: true });
      for (const p of permisos.listaPendientes()) send({ type: 'permiso', ...p });
      for (const q of preguntas.lista()) send({ type: 'pregunta', ...q });
      return;
    }
    if (msg.type !== 'send') return;
    if (!String(msg.text || '').trim()) {
      if (!Array.isArray(msg.files) || !msg.files.length) return;
      msg.text = 'Mira los archivos adjuntos.';
    }
    if (job) {
      if (pending().length >= 50) return send({ type: 'error', chatId: msg.chatId, text: 'La cola está llena (50 tareas).' });
      send({ type: 'queued', chatId: msg.chatId || null, position: pending().length + 1 });
    }
    enqueue(msg);
  });
  ws.on('close', () => chatClients.delete(ws)); // cerrar la página ya NO cancela la tarea
}

// Preguntas del modo "pregúntame antes": se enseñan en el chat y, si no estás mirando, te avisan al móvil/Telegram.
// En Telegram llegan con botones Permitir / No (ver telegram-bot.js).
permisos.alAvisar((ev) => {
  broadcast(ev);
  broadcastPanel();
  if (ev.type === 'permiso') {
    const quien = job?.seguimiento.nombreActivo() || 'La IA';
    notify.sendPush({ title: '🛑 Studio pide permiso', body: `${quien}: ${ev.cmd}`, url: ev.chatId ? `/?chat=${ev.chatId}` : '/' }).catch(() => {});
    if (notify.getSettings().notifyOn !== 'off') bot.avisarPermiso({ ...ev, agente: quien }).catch((e) => console.warn('Telegram:', e.message));
  } else if (ev.type === 'permiso-resuelto') bot.cerrarAviso('permiso', ev.id, ev.ok ? '✅ Permitido' : ev.motivo === 'tiempo' ? '⌛ Sin respuesta: no se ejecutó' : '❌ No permitido');
});

// Preguntas de los agentes (@preguntar): igual que los permisos, pero esperan un texto.
preguntas.alAvisar((ev) => {
  job?.seguimiento.evento(ev);
  broadcast(ev);
  broadcastPanel();
  if (ev.type === 'pregunta') {
    notify.sendPush({ title: `❓ ${ev.name} pregunta`, body: ev.pregunta, url: ev.chatId ? `/?chat=${ev.chatId}` : '/' }).catch(() => {});
    if (notify.getSettings().notifyOn !== 'off') bot.avisarPregunta(ev).catch((e) => console.warn('Telegram:', e.message));
  } else if (ev.type === 'pregunta-resuelta') bot.cerrarAviso('pregunta', ev.id, ev.respuesta ? '✅ Respondida' : '⌛ Sin respuesta: siguió con lo más prudente');
});

// Bot de Telegram: tus botones y respuestas llegan aquí. Solo escucha mientras hay algo esperándote.
bot.iniciar({
  hayAlgoPendiente: () => permisos.hayPendientes() || preguntas.hayPendientes(),
  alPermiso: (id, ok) => permisos.resolver(id, ok),
  alResponder: (id, texto) => preguntas.responder(id, texto),
  alOrden: ordenTelegram,
});

/** Órdenes que llegan de tu chat de Telegram (solo si activaste "tareas desde Telegram"). Devuelve el texto de respuesta. */
function ordenTelegram(comando, resto) {
  if (comando === 'estado') {
    const lineas = [];
    if (job) {
      const quien = job.seguimiento.nombreActivo() || 'La IA';
      lineas.push(`▶ ${job.title}\n${quien} · ${job.phase} · lleva ${Math.round((Date.now() - job.startedAt) / 60000)} min`);
    } else lineas.push('Ahora no hay ninguna tarea en marcha.');
    const cola = pending();
    if (cola.length) lineas.push(`En cola (${cola.length}): ${cola.slice(0, 5).map((q, i) => `${i + 1}. ${q.rutina ? `⏰ ${q.rutina.nombre}` : q.text.slice(0, 40)}`).join(' · ')}`);
    const n = necesitanView().length;
    if (n) lineas.push(`Te necesitan: ${n} (${n === 1 ? 'mírala' : 'míralas'} en Studio o contesta aquí a los avisos).`);
    return lineas.join('\n\n');
  }
  let texto = null;
  let agent = null;
  if (comando === 'tarea') {
    if (!resto) return 'Escribe /tarea y lo que quieres que haga. Ejemplo: /tarea revisa los errores del log de hoy';
    const x = resto.startsWith('/') ? plantillas.expandir(resto) : null;
    texto = x ? x.texto : resto;
    agent = x?.agent || null;
  } else {
    // Un comando rápido de Studio (/revisar el login) también vale directamente.
    const x = plantillas.expandir(`/${comando}${resto ? ` ${resto}` : ''}`);
    if (x) { texto = x.texto; agent = x.agent; }
  }
  if (!texto) {
    const rapidos = plantillas.todas().slice(0, 12).map((p) => `/${p.id}`).join(' ');
    return ['Puedo hacer esto:', '/tarea <lo que quieres>: la pongo en la cola de Studio', '/estado: qué se está haciendo y qué te espera',
      rapidos ? `Tus comandos rápidos: ${rapidos}` : ''].filter(Boolean).join('\n');
  }
  if (texto.length > 4000) return 'Es demasiado largo (máximo 4000 caracteres).';
  if (pending().length >= 50) return 'La cola está llena (50 tareas). Espera a que avance.';
  if (agent && !lib.getAgent(agent)?.enabled) agent = null;
  enqueue({ text: texto, agent }, null, 'telegram');
  const delante = pending().length - 1 + (job ? 1 : 0);
  const avisos = notify.getSettings().notifyOn !== 'off';
  return `📥 Anotada${delante ? `: tiene ${delante} delante` : ' y empezando'}. Va con "pregúntame antes": ${avisos
    ? 'si quiere ejecutar algo, te pregunto aquí. Te aviso al terminar.'
    : 'tienes los avisos de Telegram apagados, así que los permisos los das en Studio.'}`;
}

// Rutinas: entran en la misma cola. "En cola" incluye la que está en marcha (sigue en queue.json hasta acabar).
rutinas.conectar({
  encolar: (t) => enqueue({ text: t.text, agent: t.agent, provider: t.provider, routeProfile: t.routeProfile }, t.rutina),
  enCola: (id) => queue.some((q) => q.rutina?.id === id),
  colaLlena: () => pending().length >= 50,
});
rutinas.iniciar();

// Si quedaron tareas en la cola (p. ej. tras actualizar Studio), se retoman solas.
setTimeout(runNext, 3000);

if (!config.password) console.warn('⚠  Define STUDIO_PASSWORD en .env antes de usarlo.');
server.listen(config.port, config.host, () => {
  console.log(`CubaXnova Studio en http://${config.host}:${config.port}`);
  console.log(`Directorio de trabajo: ${config.workspaceDir}`);
});
