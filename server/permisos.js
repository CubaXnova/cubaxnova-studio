// Modo "pregúntame antes": la IA pide tu permiso antes de comandos peligrosos (git push, rm -r, ssh, bases de datos…).
//
// Cómo funciona:
//   1. Cuando el modo está activo, la IA (Codex o Claude) arranca con scripts/guardia/ al principio del PATH.
//      Ahí hay "guardias" con el nombre de cada comando vigilado (git, rm, ssh…).
//   2. El guardia mira los argumentos. Si es algo peligroso, pregunta a Studio por /interno/permiso y espera.
//   3. Studio te enseña la pregunta en el chat (y te avisa al móvil/Telegram). Tú pulsas Permitir o No.
//   4. Si dices que sí, el guardia ejecuta el comando real; si no (o pasan 15 min), no se ejecuta.
//
// Es un cinturón de seguridad contra ERRORES de la IA, no un muro: quien quiera saltarlo puede llamar al
// programa por su ruta completa (/usr/bin/rm). El muro de verdad es el aislamiento de systemd.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { config, ROOT } from './config.js';

export const GUARDIA_DIR = path.join(ROOT, 'scripts', 'guardia');
const PASE_FILE = path.join(config.dataDir, 'guardia.pase');
const SETTINGS_FILE = path.join(config.dataDir, 'settings.json');
export const ESPERA_MS = 15 * 60 * 1000;

// Las rutinas arrancan sin que estés mirando: para ellas el modo va siempre activo, aunque lo apagues en el chat.
let forzado = false;
/** index.js lo enciende mientras corre una tarea lanzada por una rutina (solo hay una tarea a la vez). */
export function forzarGuardia(si) { forzado = Boolean(si); }

/** ¿Está activo el modo? Por defecto SÍ. Se lee del mismo settings.json que los avisos. */
export function activo() {
  if (forzado) return true;
  try { return JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8')).askBefore !== false; } catch { return true; }
}

/** Pase secreto que usa el guardia para hablar con Studio (se crea una vez, permisos 600). */
export function pase() {
  try {
    const p = fs.readFileSync(PASE_FILE, 'utf8').trim();
    if (p.length >= 32) return p;
  } catch { /* no existe aún */ }
  const p = crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(PASE_FILE, p, { mode: 0o600 });
  return p;
}

export function paseValido(dado) {
  const a = crypto.createHash('sha256').update(String(dado || '')).digest();
  const b = crypto.createHash('sha256').update(pase()).digest();
  return crypto.timingSafeEqual(a, b);
}

/** Variables extra para la IA: el PATH con los guardias delante y cómo llegar a Studio. Vacío si el modo está apagado. */
export function entornoGuardia(basePath = process.env.PATH || '') {
  if (!activo()) return {};
  const host = ['0.0.0.0', '::', ''].includes(config.host) ? '127.0.0.1' : config.host;
  const hostUrl = host.includes(':') ? `[${host}]` : host;
  pase(); // se asegura de que exista
  return {
    PATH: `${GUARDIA_DIR}:${basePath}`,
    STUDIO_GUARDIA_URL: `http://${hostUrl}:${config.port}/interno/permiso`,
    STUDIO_GUARDIA_PASE: PASE_FILE,
    STUDIO_GUARDIA_WORKSPACE: config.workspaceDir,
  };
}

// ---------- Peticiones pendientes ----------
const pendientes = new Map(); // id -> { id, cmd, cwd, chatId, at, resolve, timer }
let avisar = () => {};
/** Studio registra aquí cómo enseñar los eventos (chat, móvil, Telegram). */
export function alAvisar(fn) { avisar = fn; }

const vista = (p) => ({ id: p.id, cmd: p.cmd, cwd: p.cwd, chatId: p.chatId, at: p.at });
export const listaPendientes = () => [...pendientes.values()].map(vista);

/** La IA pide permiso. Devuelve una promesa que se resuelve con true (sí) o false (no / tiempo agotado). */
export function pedir({ cmd, cwd, chatId = null }, esperaMs = ESPERA_MS) {
  const p = {
    id: crypto.randomUUID(),
    cmd: String(cmd || '').slice(0, 2000),
    cwd: String(cwd || '').slice(0, 500),
    chatId,
    at: Date.now(),
  };
  return new Promise((resolve) => {
    p.resolve = resolve;
    p.timer = setTimeout(() => resolver(p.id, false, 'tiempo'), esperaMs);
    pendientes.set(p.id, p);
    avisar({ type: 'permiso', ...vista(p) });
  });
}

/** Tu respuesta desde el chat. Devuelve false si esa pregunta ya no existe. */
export function resolver(id, ok, motivo = ok ? 'si' : 'no') {
  const p = pendientes.get(id);
  if (!p) return false;
  pendientes.delete(id);
  clearTimeout(p.timer);
  p.resolve(Boolean(ok));
  avisar({ type: 'permiso-resuelto', id, ok: Boolean(ok), motivo, chatId: p.chatId });
  return true;
}

/** Al pulsar Detener se rechaza todo lo que estuviera esperando. */
/** ¿Hay alguna pregunta esperando tu respuesta? (el vigilante no corta la tarea mientras tanto) */
export function hayPendientes() { return pendientes.size > 0; }

export function cancelarTodos() {
  for (const id of [...pendientes.keys()]) resolver(id, false, 'detenido');
}
