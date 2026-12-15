// Responder desde Telegram: los permisos llegan con botones Permitir / No, y las preguntas de los agentes
// se contestan respondiendo al mensaje del bot.
//
// Seguridad:
//   - Solo se aceptan pulsaciones y respuestas de TU chat privado con el bot (el que detectó Studio).
//     Si el chat guardado es un grupo, los avisos llegan pero sin botones: hay que contestar en Studio.
//   - Cada botón lleva el id único del permiso: una pulsación vieja no puede aprobar otra cosa.
//   - El bot solo escucha (getUpdates) mientras hay algo esperándote, o siempre si activas "tareas desde Telegram".
//   - Tareas desde Telegram (/tarea, /estado): apagado por defecto. Solo tu chat privado, solo mensajes de
//     después de activarlo y de los últimos minutos (un mensaje viejo guardado en Telegram no arranca nada).
//     Esas tareas van con "pregúntame antes" activo, como las rutinas.
import { getSettings, sendTelegram, tg } from './notify.js';

const ESPERA_S = 25; // espera larga de getUpdates
export const VIEJO_MS = 5 * 60_000; // un mensaje más viejo que esto no arranca tareas
const avisos = new Map(); // `${tipo}:${id}` -> { messageId, texto }
const porMensaje = new Map(); // messageId -> id de la pregunta (para las respuestas)
let ctrl = null;
let pausadoHasta = 0;
let offset = 0;

const dormir = (ms) => new Promise((r) => setTimeout(r, ms).unref?.());
const corto = (s, n) => { const t = String(s ?? ''); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };

/** ¿Se puede contestar desde Telegram? Hace falta bot configurado, la opción activa y un chat privado (id positivo). */
export function aprobarActivo(s = getSettings()) {
  return Boolean(s.telegramToken && s.telegramChatId && s.telegramAprobar !== false && /^\d+$/.test(String(s.telegramChatId)));
}
/** ¿Se pueden mandar tareas desde Telegram? Además de lo anterior, hay que activarlo a propósito. */
export function tareasActivas(s = getSettings()) {
  return aprobarActivo(s) && s.telegramTareas === true;
}

/**
 * Lee un update de Telegram y dice qué hacer. Función pura (se prueba sin red).
 * Devuelve { accion: 'permiso', id, ok, callbackId } | { accion: 'respuesta', messageId, texto } | { accion: 'ignorar', callbackId? }.
 */
export function interpretar(update, chatId, { tareas = false, desde = 0, ahora = Date.now() } = {}) {
  const mio = (chat, from) => chat?.type === 'private' && String(chat.id) === String(chatId) && String(from?.id) === String(chatId);
  const cq = update?.callback_query;
  if (cq) {
    const m = /^p([01]):([0-9a-f-]{36})$/.exec(String(cq.data || ''));
    if (!m || !mio(cq.message?.chat, cq.from)) return { accion: 'ignorar', callbackId: cq.id };
    return { accion: 'permiso', id: m[2], ok: m[1] === '1', callbackId: cq.id };
  }
  const msg = update?.message;
  if (msg && msg.reply_to_message && typeof msg.text === 'string' && msg.text.trim() && mio(msg.chat, msg.from)) {
    return { accion: 'respuesta', messageId: msg.reply_to_message.message_id, texto: msg.text.trim() };
  }
  // Órdenes (/tarea, /estado…): solo con la opción activa, de tu chat privado y recientes.
  if (tareas && msg && !msg.reply_to_message && typeof msg.text === 'string' && mio(msg.chat, msg.from)) {
    const fecha = Number(msg.date) * 1000;
    if (!fecha || fecha < ahora - VIEJO_MS || fecha < desde - 1000) return { accion: 'ignorar' };
    const m = /^\/([a-z0-9][a-z0-9-]{0,29})(?:@\w+)?(?:\s+([\s\S]*))?$/i.exec(msg.text.trim());
    if (!m) return { accion: 'orden', comando: 'ayuda', resto: '' };
    return { accion: 'orden', comando: m[1].toLowerCase(), resto: (m[2] || '').trim() };
  }
  return { accion: 'ignorar' };
}

/** Aviso de permiso. Con la opción activa lleva botones; si no, es solo un aviso como antes. */
export async function avisarPermiso({ id, cmd, agente }) {
  const s = getSettings();
  if (!s.telegramToken || !s.telegramChatId) return;
  const conBotones = aprobarActivo(s);
  const texto = `🛑 ${agente || 'La IA'} pide permiso para:\n\n${corto(cmd, 1500)}\n\n${conBotones ? 'Pulsa un botón' : 'Entra en Studio para permitirlo o no'} (espera 15 min).`;
  const extra = conBotones ? { reply_markup: { inline_keyboard: [[{ text: '✅ Permitir', callback_data: `p1:${id}` }, { text: '❌ No', callback_data: `p0:${id}` }]] } } : {};
  const m = await sendTelegram(texto, extra);
  avisos.set(`permiso:${id}`, { messageId: m?.message_id, texto });
}

/** Aviso de pregunta de un agente. Se contesta respondiendo a este mensaje. */
export async function avisarPregunta({ id, name, pregunta }) {
  const s = getSettings();
  if (!s.telegramToken || !s.telegramChatId) return;
  const conRespuesta = aprobarActivo(s);
  const texto = `❓ ${name || 'Un agente'} pregunta:\n\n${corto(pregunta, 1500)}\n\n${conRespuesta ? 'Responde a este mensaje con tu respuesta' : 'Entra en Studio para contestar'} (espera 30 min).`;
  const extra = conRespuesta ? { reply_markup: { force_reply: true, input_field_placeholder: 'Tu respuesta' } } : {};
  const m = await sendTelegram(texto, extra);
  avisos.set(`pregunta:${id}`, { messageId: m?.message_id, texto });
  if (m?.message_id) porMensaje.set(m.message_id, id);
}

/** Cuando se resuelve (desde donde sea), el mensaje de Telegram dice cómo acabó y pierde los botones. */
export function cerrarAviso(tipo, id, resultado) {
  const a = avisos.get(`${tipo}:${id}`);
  if (!a) return;
  avisos.delete(`${tipo}:${id}`);
  for (const [mid, qid] of porMensaje) if (qid === id) porMensaje.delete(mid);
  const s = getSettings();
  if (!a.messageId || !s.telegramToken || !s.telegramChatId) return;
  tg(s.telegramToken, 'editMessageText', { chat_id: s.telegramChatId, message_id: a.messageId, text: `${a.texto}\n\n${resultado}` })
    .catch(() => { /* el mensaje pudo borrarse: no pasa nada */ });
}

/** Detectar el chat también usa getUpdates: se para el bot unos segundos para no chocar. */
export function pausar(ms = 15_000) {
  pausadoHasta = Date.now() + ms;
  ctrl?.abort();
}

/** Bucle del bot. `hayAlgoPendiente` evita escuchar cuando no hay nada que contestar. */
export function iniciar({ hayAlgoPendiente, alPermiso, alResponder, alOrden = null }) {
  if (process.env.STUDIO_SIN_BOT === '1') return; // pruebas
  (async () => {
    for (;;) {
      const s = getSettings();
      const escuchar = hayAlgoPendiente() || (alOrden && tareasActivas(s));
      if (Date.now() < pausadoHasta || !aprobarActivo(s) || !escuchar) { await dormir(3000); continue; }
      ctrl = new AbortController();
      try {
        const updates = await tg(s.telegramToken, 'getUpdates',
          { offset, timeout: ESPERA_S, allowed_updates: ['message', 'callback_query'] },
          { timeoutMs: (ESPERA_S + 10) * 1000, signal: ctrl.signal });
        for (const u of updates) {
          offset = Math.max(offset, u.update_id + 1);
          await atender(u, s, { alPermiso, alResponder, alOrden });
        }
      } catch (e) {
        if (ctrl.signal.aborted) continue; // pausado a propósito
        // 409: el bot tiene un webhook o hay otro programa leyendo sus mensajes.
        console.warn('Bot de Telegram:', e.code === 409 ? 'otro programa está leyendo este bot (¿webhook?). Reintento en 1 min.' : e.message);
        await dormir(e.code === 409 ? 60_000 : 10_000);
      }
    }
  })();
}

async function atender(u, s, { alPermiso, alResponder, alOrden }) {
  const r = interpretar(u, s.telegramChatId, { tareas: Boolean(alOrden && tareasActivas(s)), desde: Number(s.telegramTareasDesde) || 0 });
  const contestar = (text) => r.callbackId && tg(s.telegramToken, 'answerCallbackQuery', { callback_query_id: r.callbackId, text }).catch(() => {});
  if (r.accion === 'permiso') {
    const hecho = alPermiso(r.id, r.ok);
    contestar(hecho ? (r.ok ? 'Permitido' : 'No permitido') : 'Esa pregunta ya no está pendiente');
  } else if (r.accion === 'respuesta') {
    const id = porMensaje.get(r.messageId);
    const hecho = id && alResponder(id, r.texto);
    if (!hecho) await sendTelegram('Esa pregunta ya no está pendiente. Si la tarea sigue, contesta en Studio.').catch(() => {});
  } else if (r.accion === 'orden') {
    let texto;
    try { texto = await alOrden(r.comando, r.resto); } catch (e) { texto = `No pude: ${e.message}`; }
    if (texto) await sendTelegram(corto(texto, 3500)).catch(() => {});
  } else contestar('');
}
