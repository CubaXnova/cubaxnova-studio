// Puente con Codex CLI (`codex exec --json`) + orquestación de subagentes.
//
// Cómo funcionan los subagentes:
//   1. El agente principal recibe sus instrucciones y la lista de subagentes activos.
//   2. Si quiere ayuda, escribe en su respuesta líneas del tipo:  @delegar <id>: <tarea>
//   3. El servidor ejecuta cada subagente (uno detrás de otro, en el mismo directorio de trabajo)
//      y le devuelve los resultados al principal, que los integra y contesta al usuario.
//   4. Cualquier agente puede escribir  @preguntar: <pregunta>  cuando necesita una decisión tuya.
//      La tarea se pausa hasta que contestas (ver preguntas.js) y el agente sigue en el mismo hilo.
//
// Cada ejecución lleva una clave `run` ('p' el principal, 'd1', 'd2'… cada delegación) para el panel En vivo.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { watchAgent } from './agent-watchdog.js';
import { config, ROOT, safeEnv } from './config.js';
import { listAgents, getAgent } from './library.js';
import { runClaude } from './claude.js';
import { entornoGuardia, hayPendientes } from './permisos.js';
import { bloque as memoriaBloque } from './memoria.js';
import { sacarPregunta, quitarPreguntas, promptRespuesta, MAX_POR_AGENTE } from './preguntas.js';

const CHATS_DIR = path.join(config.dataDir, 'chats');
const MAX_ROUNDS = 2;

function codexBin() {
  if (config.codexBin) return config.codexBin;
  const local = path.join(ROOT, 'node_modules', '.bin', 'codex');
  return fs.existsSync(local) ? local : 'codex';
}

export function codexEnv() {
  return safeEnv({ HOME: config.agentHome, CODEX_HOME: path.join(config.agentHome, '.codex') });
}

/** Entorno de la IA cuando trabaja: igual que codexEnv más los guardias del modo "pregúntame antes". */
export function codexRunEnv() {
  return { ...codexEnv(), ...entornoGuardia() };
}

// Imágenes que crea Codex (imagegen) se guardan en su carpeta interna. Tras cada turno, las nuevas se copian a
// workspace/generadas/ para que se vean en el chat y en Archivos.
const GEN_DIR = () => path.join(config.agentHome, '.codex', 'generated_images');
function newGeneratedImages(since) {
  const out = [];
  const walk = (dir, depth) => {
    if (depth > 4 || !fs.existsSync(dir)) return;
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p, depth + 1);
      else if (/\.(png|jpe?g|webp)$/i.test(e.name) && fs.statSync(p).mtimeMs >= since) out.push(p);
    }
  };
  walk(GEN_DIR(), 0);
  const dest = path.join(config.workspaceDir, 'generadas');
  return out.map((src) => {
    fs.mkdirSync(dest, { recursive: true });
    const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
    const name = `${stamp}-${path.basename(src)}`;
    fs.copyFileSync(src, path.join(dest, name));
    return `generadas/${name}`;
  });
}

/** Ejecuta un turno de Codex. Devuelve { threadId, text, error, generated }. */
export function runCodex({ prompt, threadId, onItem, signal, images = [], routeProfile = 'native' }) {
  if (signal?.aborted) return Promise.resolve({ threadId, text: '', generated: [], error: 'Detenido' });
  // En el VPS la caja la pone systemd; ahí desactivamos del todo la de Codex (bwrap no funciona en Ubuntu reciente).
  const sandbox = config.codexSandbox === 'danger-full-access'
    ? ['--dangerously-bypass-approvals-and-sandbox']
    : ['-c', `sandbox_mode="${config.codexSandbox}"`];
  const common = ['--json', '--skip-git-repo-check', ...sandbox];
  if (routeProfile === 'freellmapi') {
    if (!config.freellmapiApiKey) return Promise.resolve({ threadId, text: '', error: 'FreeLLMAPI no está configurado: falta FREELLMAPI_API_KEY.' });
    common.push(
      '-c', `model=${JSON.stringify(config.freellmapiCodexModel)}`,
      '-c', 'model_provider="freellmapi"',
      '-c', 'model_providers.freellmapi.name="FreeLLMAPI"',
      '-c', `model_providers.freellmapi.base_url=${JSON.stringify(`${config.freellmapiUrl}/v1`)}`,
      '-c', 'model_providers.freellmapi.wire_api="responses"',
      '-c', 'model_providers.freellmapi.env_key="FREELLMAPI_API_KEY"',
      '-c', 'model_providers.freellmapi.requires_openai_auth=false',
      '-c', `model_providers.freellmapi.model_catalog_url=${JSON.stringify(`${config.freellmapiUrl}/v1/codex/models`)}`,
    );
  } else if (config.codexModel) common.push('-m', config.codexModel);
  // Imágenes adjuntas: Codex las "ve". Se usa --image=RUTA para que cada flag tome exactamente un valor.
  for (const img of images) common.push(`--image=${img}`);
  const args = threadId
    ? ['exec', 'resume', ...common, threadId, '-']
    : ['exec', ...common, '-C', config.workspaceDir, '-'];

  const started = Date.now() - 1000;
  return new Promise((resolveRaw) => {
    const resolve = (r) => {
      let generated = [];
      try { generated = newGeneratedImages(started); } catch { /* sin imágenes */ }
      resolveRaw({ ...r, generated });
    };
    const child = spawn(codexBin(), args, {
      cwd: config.workspaceDir,
      env: { ...codexRunEnv(), ...(routeProfile === 'freellmapi' ? { FREELLMAPI_API_KEY: config.freellmapiApiKey } : {}) },
      detached: true,
    });
    let buf = '';
    let stderr = '';
    let tid = threadId || null;
    let text = '';
    let error = null;
    const watchdog = watchAgent(child, { signal, idleMs: config.agentIdleMs, maxMs: config.agentMaxMs, enPausa: hayPendientes });
    child.stdin.on('error', () => { /* proceso cerrado */ });

    child.stdout.on('data', (chunk) => {
      buf += chunk;
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        let ev;
        try { ev = JSON.parse(line); } catch { continue; }
        watchdog.touch();
        if (ev.type === 'thread.started') tid = ev.thread_id;
        else if (ev.type === 'item.started' || ev.type === 'item.updated' || ev.type === 'item.completed') {
          const it = ev.item || {};
          if (ev.type === 'item.completed' && it.type === 'agent_message') text = it.text || text;
          onItem?.({ phase: ev.type.split('.')[1], ...simplify(it) });
        } else if (ev.type === 'turn.failed') error = ev.error?.message || 'El turno falló';
        else if (ev.type === 'error') error = ev.message || 'Error de Codex';
      }
    });
    child.stderr.on('data', (d) => { stderr = (stderr + d).slice(-4000); });
    child.on('error', (e) => { watchdog.dispose(); resolve({ threadId: tid, text, error: e.code === 'ENOENT' ? 'No encuentro Codex. Ejecuta: npm install' : e.message }); });
    child.on('close', (code) => {
      const stopReason = watchdog.dispose();
      if (stopReason || signal?.aborted) error = stopReason || 'Detenido';
      else if (code !== 0 && !error) error = stderr.trim().split('\n').slice(-3).join('\n') || `Codex terminó con código ${code}`;
      resolve({ threadId: tid, text, error });
    });
    child.stdin.end(prompt);
  });
}

function simplify(it) {
  const out = { id: it.id, kind: it.type };
  if (it.type === 'agent_message' || it.type === 'reasoning') out.text = it.text || '';
  if (it.type === 'command_execution') {
    out.command = it.command;
    out.exitCode = it.exit_code;
    out.status = it.status;
    out.output = String(it.aggregated_output || '').slice(-3000);
  }
  if (it.type === 'file_change') out.changes = (it.changes || []).map((c) => `${c.kind} ${c.path}`);
  if (it.type === 'mcp_tool_call') out.text = `${it.server}/${it.tool}`;
  if (it.type === 'web_search') out.text = it.query;
  if (it.type === 'todo_list') out.items = (it.items || []).map((t) => `${t.completed ? '✔' : '•'} ${t.text}`);
  if (it.type === 'error') out.text = it.message;
  return out;
}

// ---------- Prompts ----------

function principalPrompt(agent, team) {
  const roster = team.length
    ? team.map((a) => `- ${a.id}: ${a.description}`).join('\n')
    : '(no hay subagentes activos)';
  return `# Tu papel: ${agent.name}
${agent.instructions}
${memoriaBloque()}
# Equipo de subagentes disponible
${roster}

Para pedir ayuda a un subagente escribe, en una línea propia de tu respuesta:
@delegar <id>: <tarea concreta y autocontenida>
Puedes delegar a varios (máximo ${config.maxDelegations} por turno). Recibirás sus resultados y luego darás la respuesta final.
Si no hace falta delegar, responde directamente.
${PREGUNTAR}`;
}

function subagentPrompt(agent, task) {
  return `# Tu papel: ${agent.name} (subagente)
${agent.instructions}
${memoriaBloque()}
Trabajas en el directorio ${config.workspaceDir}, el mismo que el agente principal.
Haz SOLO la tarea encargada y termina con un resumen breve de lo que hiciste y de lo que encontraste.
${PREGUNTAR}

# Tarea encargada
${task}`;
}

const PREGUNTAR = `
Si necesitas una decisión del usuario que no puedes deducir (y equivocarte costaría trabajo o no se puede deshacer),
escribe en una línea propia:
@preguntar: <pregunta concreta, con las opciones si las hay>
y termina ahí tu turno. Recibirás su respuesta y seguirás. No preguntes lo que puedas averiguar tú mismo.`;

const DELEGATE_RE = /^\s*@delegar\s+([a-z0-9-]+)\s*:\s*(.+)$/gim;

// ---------- Chats ----------

export function listChats() {
  const out = [];
  for (const f of fs.readdirSync(CHATS_DIR)) {
    if (!f.endsWith('.json')) continue;
    // Un chat dañado no debe romper la lista entera: se salta y se avisa en el log.
    try {
      const c = JSON.parse(fs.readFileSync(path.join(CHATS_DIR, f), 'utf8'));
      out.push({ id: c.id, title: c.title, updated: c.updated });
    } catch (e) { console.warn(`Chat dañado, se omite: ${f} (${e.message})`); }
  }
  return out.sort((a, b) => b.updated - a.updated);
}
export function loadChat(id) {
  if (!/^[a-f0-9-]{36}$/.test(id)) return null;
  const f = path.join(CHATS_DIR, `${id}.json`);
  return fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : null;
}
function saveChat(c) { c.updated = Date.now(); fs.writeFileSync(path.join(CHATS_DIR, `${c.id}.json`), JSON.stringify(c, null, 1)); }
/** Añade una entrada al historial de un chat (p. ej. la "foto" para deshacer). */
export function addChatEntry(chatId, entry) {
  const c = loadChat(chatId);
  if (!c) return;
  c.messages.push({ ...entry, at: Date.now() });
  saveChat(c);
}
/** Marca deshecha la tarea entera o, con `ruta`, solo ese archivo (se ve tachado en el chat). */
export function markUndone(chatId, hash, ruta = null) {
  const c = loadChat(chatId);
  if (!c) return;
  for (const m of c.messages) {
    if (m.role !== 'snapshot' || m.hash !== hash) continue;
    if (!ruta) m.undone = true;
    else for (const f of m.files || []) if (f.path === ruta) f.undone = true;
  }
  saveChat(c);
}
export function deleteChat(id) { if (/^[a-f0-9-]{36}$/.test(id)) fs.rmSync(path.join(CHATS_DIR, `${id}.json`), { force: true }); }

/**
 * Procesa un mensaje del usuario. `emit` manda eventos a la interfaz en vivo.
 */
export const PROVIDERS = { codex: 'Codex', claude: 'Claude' };

export async function sendMessage({ chatId, text, agentId, emit, signal, files = [], provider = 'codex', routeProfile = 'native', preguntar = null, title = null }) {
  if (!PROVIDERS[provider]) provider = 'codex';
  if (!['native', 'freellmapi'].includes(routeProfile)) routeProfile = 'native';
  const runAgent = provider === 'claude' ? runClaude : runCodex;
  let chat = chatId && loadChat(chatId);
  if (!chat) chat = { id: crypto.randomUUID(), title: String(title || text).slice(0, 60), threadId: null, agentId: null, messages: [] };
  emit({ type: 'chat', chatId: chat.id, title: chat.title });

  const agents = listAgents().filter((a) => a.enabled);
  const principal = agents.find((a) => a.id === agentId) || agents.find((a) => a.role === 'principal') || agents[0];
  if (!principal) { emit({ type: 'error', text: 'No hay agentes activos. Activa uno en el panel de Agentes.' }); return; }
  const team = agents.filter((a) => a.id !== principal.id && a.role !== 'principal');

  // Adjuntos (rutas relativas al workspace, ya validadas al subirlos).
  files = files.filter((f) => typeof f === 'string' && /^subidas\/[\w.-]+$/.test(f) && fs.existsSync(path.join(config.workspaceDir, f)));
  const images = files.filter((f) => /\.(png|jpe?g|gif|webp)$/i.test(f)).map((f) => path.join(config.workspaceDir, f));
  if (files.length) text += `\n\n[Archivos adjuntos en el directorio de trabajo: ${files.join(', ')}]`;
  chat.messages.push({ role: 'user', text: text.replace(/\n\n\[Archivos adjuntos[^\]]*\]$/, ''), files, at: Date.now() });
  saveChat(chat);

  /**
   * Si el agente escribió "@preguntar:", pausa la tarea hasta tu respuesta.
   * Devuelve el texto con el que sigue el agente, o null si no preguntó (o ya preguntó demasiado).
   * Lanza 'Detenido' si pulsas Detener mientras espera.
   */
  async function quizaPreguntar(r, { run, agent, name, hechas }) {
    const pregunta = preguntar && hechas < MAX_POR_AGENTE ? sacarPregunta(r.text) : null;
    if (!pregunta) return null;
    chat.messages.push({ role: 'pregunta', agent: agent.id, text: pregunta, at: Date.now() });
    saveChat(chat);
    const respuesta = await preguntar({ run, agent: agent.id, name, pregunta });
    if (signal?.aborted) throw new Error('Detenido');
    chat.messages.push({ role: 'respuesta', agent: agent.id, text: respuesta || '(sin respuesta)', at: Date.now() });
    saveChat(chat);
    return promptRespuesta(respuesta);
  }

  // Si cambia el agente o el cerebro (Codex/Claude) se empieza un hilo nuevo con sus instrucciones.
  let threadId = chat.agentId === principal.id && (chat.provider || 'codex') === provider && (chat.routeProfile || 'native') === routeProfile ? chat.threadId : null;
  let prompt = threadId ? text : `${principalPrompt(principal, team)}\n\n# Mensaje del usuario\n${text}`;
  const nombre = `${principal.name} · ${PROVIDERS[provider]}`;
  let rondas = 0;
  let preguntasPrincipal = 0;
  let firstTurn = true;
  let delegacion = 0;

  try {
    for (;;) {
      emit({ type: 'turn', run: 'p', agent: principal.id, name: nombre });
      const r = await runAgent({ prompt, threadId, signal, images: firstTurn ? images : [], routeProfile, onItem: (item) => emit({ type: 'item', run: 'p', agent: principal.id, item }) });
      firstTurn = false;
      threadId = r.threadId;
      chat.threadId = threadId;
      chat.agentId = principal.id;
      chat.provider = provider;
      chat.routeProfile = routeProfile;
      if (r.error) {
        chat.messages.push({ role: 'error', text: r.error, at: Date.now() });
        saveChat(chat);
        emit({ type: 'error', text: r.error });
        return;
      }

      const preguntaPendiente = preguntar && preguntasPrincipal < MAX_POR_AGENTE && sacarPregunta(r.text);
      // Si pregunta, ese turno no delega: primero tu respuesta, luego el agente decide.
      const delegations = preguntaPendiente ? [] : [...r.text.matchAll(DELEGATE_RE)]
        .map((m) => ({ id: m[1].toLowerCase(), task: m[2].trim() }))
        .filter((d) => team.some((a) => a.id === d.id))
        .slice(0, config.maxDelegations);
      let visible = quitarPreguntas(r.text.replace(DELEGATE_RE, ''));
      if (r.generated?.length) visible += `\n\n${r.generated.map((g) => `![imagen generada](${g})`).join('\n')}`;
      if (visible) chat.messages.push({ role: 'assistant', agent: principal.id, text: visible, at: Date.now() });
      emit({ type: 'message', run: 'p', agent: principal.id, name: principal.name, text: visible });

      const sigue = await quizaPreguntar(r, { run: 'p', agent: principal, name: principal.name, hechas: preguntasPrincipal });
      if (sigue) { preguntasPrincipal += 1; prompt = sigue; continue; }

      if (!delegations.length || rondas === MAX_ROUNDS) break;
      rondas += 1;

      const results = [];
      for (const d of delegations) {
        if (signal?.aborted) return;
        const sub = getAgent(d.id);
        const run = `d${++delegacion}`;
        chat.messages.push({ role: 'delegation', agent: d.id, text: d.task, at: Date.now() });
        emit({ type: 'delegation', run, parentRun: 'p', from: principal.id, agent: d.id, name: sub.name, task: d.task });
        let sprompt = subagentPrompt(sub, d.task);
        let sthread = null;
        let hechas = 0;
        let sr;
        for (;;) {
          sr = await runAgent({ prompt: sprompt, threadId: sthread, signal, routeProfile, onItem: (item) => emit({ type: 'item', run, agent: d.id, item }) });
          sthread = sr.threadId;
          if (sr.error) break;
          const siguiente = await quizaPreguntar(sr, { run, agent: sub, name: sub.name, hechas });
          if (!siguiente) break;
          hechas += 1;
          sprompt = siguiente;
        }
        let out = sr.error ? `ERROR: ${sr.error}` : quitarPreguntas(sr.text);
        if (sr.generated?.length) out += `\n\n${sr.generated.map((g) => `![imagen generada](${g})`).join('\n')}`;
        chat.messages.push({ role: 'subagent', agent: d.id, text: out, at: Date.now() });
        emit({ type: 'message', run, agent: d.id, name: sub.name, sub: true, text: out });
        results.push(`## ${d.id}\n${out}`);
        saveChat(chat);
      }
      prompt = `Resultados de los subagentes:\n\n${results.join('\n\n')}\n\nIntegra estos resultados y responde al usuario. Delega otra vez solo si es imprescindible.`;
    }
  } catch (e) {
    if (e.message !== 'Detenido') throw e;
    saveChat(chat);
    emit({ type: 'error', text: 'Detenido' });
    return;
  }
  saveChat(chat);
  emit({ type: 'done', chatId: chat.id });
}
