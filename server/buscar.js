// Buscar en todos los chats: título y mensajes (tuyos, de los agentes, preguntas y respuestas).
// Sin índice: lee los chats del disco, del más nuevo al más viejo. Sin tildes ni mayúsculas ("cancion" encuentra "Canción").
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';

const CHATS_DIR = path.join(config.dataDir, 'chats');
const ROLES = new Set(['user', 'assistant', 'subagent', 'delegation', 'pregunta', 'respuesta', 'error']);
export const MAX_RESULTADOS = 40;
const MAX_CHATS = 500;
const POR_CHAT = 3;

/** Quita tildes y pasa a minúsculas sin cambiar la longitud (así las posiciones sirven en el texto original). */
export const plano = (s) => String(s ?? '').replace(/[^\u0000-\u007f]/g, (c) => {
  const b = c.normalize('NFD')[0].toLowerCase();
  return b.length === 1 ? b : c;
}).toLowerCase();

function fragmento(texto, i, largo) {
  const a = Math.max(0, i - 60);
  const b = Math.min(texto.length, i + largo + 80);
  return `${a > 0 ? '…' : ''}${texto.slice(a, b).replace(/\s+/g, ' ').trim()}${b < texto.length ? '…' : ''}`;
}

/** Devuelve [{ chatId, title, updated, hits: [{ i, role, fragmento }] }], los chats más recientes primero. */
export function buscarChats(consulta) {
  const q = plano(String(consulta ?? '').trim().replace(/\s+/g, ' '));
  if (q.length < 2) throw new Error('Escribe al menos 2 letras');
  if (q.length > 100) throw new Error('Búsqueda demasiado larga (máx. 100)');
  let archivos = [];
  try {
    archivos = fs.readdirSync(CHATS_DIR).filter((f) => /^[a-f0-9-]{36}\.json$/.test(f))
      .map((f) => ({ f, t: fs.statSync(path.join(CHATS_DIR, f)).mtimeMs }))
      .sort((a, b) => b.t - a.t).slice(0, MAX_CHATS);
  } catch { return []; }
  const out = [];
  for (const { f } of archivos) {
    let c;
    try { c = JSON.parse(fs.readFileSync(path.join(CHATS_DIR, f), 'utf8')); } catch { continue; }
    const hits = [];
    const enTitulo = plano(c.title).includes(q);
    (c.messages || []).forEach((m, i) => {
      if (hits.length >= POR_CHAT || !ROLES.has(m.role) || typeof m.text !== 'string') return;
      const p = plano(m.text).indexOf(q);
      if (p >= 0) hits.push({ i, role: m.role, fragmento: fragmento(m.text, p, q.length) });
    });
    if (enTitulo || hits.length) out.push({ chatId: c.id, title: c.title || 'Sin título', updated: c.updated, hits });
    if (out.length >= MAX_RESULTADOS) break;
  }
  return out;
}
